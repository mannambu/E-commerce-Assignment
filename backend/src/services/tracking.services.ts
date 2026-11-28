import { ClientSession, ObjectId } from 'mongodb'
import HTTP_STATUS from '~/constants/httpStatus'
import { USERS_MESSAGES } from '~/constants/messages'
import { ErrorWithStatus } from '~/models/Errors'
import Order from '~/models/schemas/Order.schema'
import DailyHealthLog, { ConsumedMeal, HealthProfileChange } from '~/models/schemas/DailyHealthLog.schema'
import User, { HealthProfile } from '~/models/schemas/User.schema'
import { MealSlot, NutritionSnapshot, toLocalDate } from '~/models/schemas/common'
import { calculateHealthMetrics } from '~/utils/health'
import databaseService from '~/services/database.services'
import settingsService from '~/services/settings.services'

type CaloriesPayload = {
  date: string | Date
  caloriesConsumed: number
  sourceType: ConsumedMeal['sourceType']
  sourceId?: string
  sourceItemId?: string
  consumptionKey?: string
  foodName?: string
  mealSlot?: MealSlot
  quantity?: number
  nutritionConsumed?: NutritionSnapshot
  note?: string
}

class TrackingService {
  private normalizeDate(value: string | Date) {
    try {
      return toLocalDate(value)
    } catch {
      throw new ErrorWithStatus({ message: 'Ngày không hợp lệ', status: HTTP_STATUS.BAD_REQUEST })
    }
  }

  private async getUserOrThrow(userId: string, session?: ClientSession): Promise<User> {
    const user = await databaseService.users.findOne(
      { _id: new ObjectId(userId) },
      { projection: { healthProfile: 1 }, session }
    )
    if (!user) throw new ErrorWithStatus({ message: USERS_MESSAGES.USER_NOT_FOUND, status: HTTP_STATUS.NOT_FOUND })
    const pending = user.healthProfile?.pendingGoalChange
    const today = toLocalDate(new Date())
    if (pending && pending.effectiveFromDate <= today) {
      if (!session) return databaseService.withTransaction((transaction) => this.getUserOrThrow(userId, transaction))
      const profile: HealthProfile = {
        ...user.healthProfile!,
        goal: pending.goal,
        ...calculateHealthMetrics(
          { ...user.healthProfile!, goal: pending.goal },
          await settingsService.getHealthConfig(session)
        ),
        version: (user.healthProfile!.version || 0) + 1,
        calculatedAt: new Date()
      }
      delete profile.pendingGoalChange
      await databaseService.users.updateOne(
        { _id: user._id },
        { $set: { healthProfile: profile }, $currentDate: { updated_at: true } },
        { session }
      )
      user.healthProfile = profile
      await this.ensureDay(user, today, session)
      await databaseService.dailyHealthLogs.updateOne(
        { userId: user._id, date: today },
        {
          $set: { targetSnapshot: { calories: profile.targetCalories!, nutrition: profile.macroDistribution } },
          $push: {
            profileChanges: {
              changedAt: new Date(),
              reason: 'GoalActivated',
              effectiveFromDate: pending.effectiveFromDate,
              profileSnapshot: profile
            }
          },
          $currentDate: { updatedAt: true }
        },
        { session }
      )
    }
    return user
  }

  async getEffectiveHealthUser(userId: string) {
    return this.getUserOrThrow(userId)
  }

  private async ensureDay(user: User, date: string, session?: ClientSession) {
    const now = new Date()
    const day: DailyHealthLog = {
      userId: user._id!,
      date,
      targetSnapshot: {
        calories: user.healthProfile?.targetCalories || 0,
        nutrition: user.healthProfile?.macroDistribution
      },
      meals: [],
      profileChanges: [],
      createdAt: now,
      updatedAt: now
    }
    try {
      await databaseService.dailyHealthLogs.updateOne(
        { userId: user._id!, date },
        { $setOnInsert: day },
        { upsert: true, session }
      )
    } catch (error) {
      // Hai request cùng tạo ngày mới: chỉ bỏ qua duplicate ngoài transaction.
      if (session || (error as { code?: number }).code !== 11000) throw error
    }
  }

  async recordCaloriesLog(userId: string, payload: CaloriesPayload, session?: ClientSession) {
    const user = await this.getUserOrThrow(userId, session)
    const date = this.normalizeDate(payload.date)
    const calories = Number(payload.caloriesConsumed)
    if (!Number.isFinite(calories) || calories < 0) {
      throw new ErrorWithStatus({ message: 'Calories phải là số không âm', status: HTTP_STATUS.BAD_REQUEST })
    }
    await this.ensureDay(user, date, session)
    const mealId = new ObjectId()
    const meal: ConsumedMeal = {
      _id: mealId,
      consumptionKey: payload.consumptionKey || `manual:${mealId}`,
      sourceType: payload.sourceType,
      sourceId: payload.sourceId ? new ObjectId(payload.sourceId) : undefined,
      sourceItemId: payload.sourceItemId ? new ObjectId(payload.sourceItemId) : undefined,
      foodName: payload.foodName || payload.note || 'Món nhập tay',
      mealSlot: payload.mealSlot,
      quantity: payload.quantity ?? 1,
      caloriesConsumed: calories,
      nutritionConsumed: payload.nutritionConsumed,
      consumedAt: new Date(),
      note: payload.note || ''
    }
    // Kiểm tra mã và thêm món trong cùng một update, không dùng find rồi push.
    await databaseService.dailyHealthLogs.updateOne(
      { userId: user._id!, date, 'meals.consumptionKey': { $ne: meal.consumptionKey } },
      { $push: { meals: meal }, $currentDate: { updatedAt: true } },
      { session }
    )
    const day = await databaseService.dailyHealthLogs.findOne({ userId: user._id!, date }, { session })
    return day!.meals.find((entry) => entry.consumptionKey === meal.consumptionKey)!
  }

  async recordOrderCalories(userId: string, order: Order, session?: ClientSession) {
    const logs: ConsumedMeal[] = []
    for (const delivery of order.deliveries) {
      if (delivery.status !== 'Completed') continue
      for (const item of delivery.items) {
        const consumptionKey = item.mealPlanItemId
          ? `meal-plan:${item.mealPlanItemId}`
          : `order:${order._id}:item:${item._id}`
        logs.push(
          await this.recordCaloriesLog(
            userId,
            {
              date: delivery.date,
              sourceType: 'Order',
              sourceId: String(order._id),
              sourceItemId: String(item._id),
              consumptionKey,
              foodName: item.foodName,
              mealSlot: item.mealSlot,
              quantity: item.quantity,
              caloriesConsumed: item.calories * item.quantity,
              nutritionConsumed: {
                protein: item.nutrition.protein * item.quantity,
                carb: item.nutrition.carb * item.quantity,
                fat: item.nutrition.fat * item.quantity
              },
              note: order.note
            },
            session
          )
        )
      }
    }
    return logs
  }

  async addManualCalories(
    userId: string,
    payload: { date: string; caloriesConsumed: number; note?: string; foodName?: string }
  ) {
    return this.recordCaloriesLog(userId, { ...payload, sourceType: 'Manual' })
  }

  async saveHealthProfile(userId: string, profile: HealthProfile, reason: HealthProfileChange['reason']) {
    await databaseService.withTransaction(async (session) => {
      const user = await this.getUserOrThrow(userId, session)
      const date = this.normalizeDate(new Date())
      await this.ensureDay(user, date, session)
      const snapshot = { ...profile, version: (user.healthProfile?.version || 0) + 1, calculatedAt: new Date() }
      await databaseService.users.updateOne(
        { _id: user._id },
        { $set: { healthProfile: snapshot }, $currentDate: { updated_at: true } },
        { session }
      )
      await databaseService.dailyHealthLogs.updateOne(
        { userId: user._id!, date },
        {
          $set: { targetSnapshot: { calories: snapshot.targetCalories || 0, nutrition: snapshot.macroDistribution } },
          $push: { profileChanges: { changedAt: new Date(), reason, profileSnapshot: snapshot } },
          $currentDate: { updatedAt: true }
        },
        { session }
      )
    })
  }

  private detectAbnormalWeightChange(
    logs: Array<{ date: string; weightKg?: number }>,
    targetDate: string,
    newWeightKg: number
  ) {
    const prior = logs
      .filter((entry) => entry.date < targetDate && typeof entry.weightKg === 'number')
      .sort((a, b) => a.date.localeCompare(b.date))
    if (!prior.length) return null

    const targetMs = Date.parse(`${targetDate}T00:00:00Z`)
    const reasons: string[] = []
    let flaggedRef: { date: string; weightKg: number; diffKg: number; percentDiff: number; daysDiff: number } | null =
      null

    for (let i = prior.length - 1; i >= 0; i--) {
      const ref = prior[i]
      const daysDiff = Math.round((targetMs - Date.parse(`${ref.date}T00:00:00Z`)) / 86400000)
      if (daysDiff <= 0 || daysDiff > 30) continue
      const diffKg = Math.abs(newWeightKg - ref.weightKg!)
      const percentDiff = ref.weightKg! > 0 ? (diffKg / ref.weightKg!) * 100 : 0

      if (daysDiff <= 7 && percentDiff > 5) {
        reasons.push(`Thay đổi ${percentDiff.toFixed(1)}% (>5%) trong ${daysDiff} ngày`)
      }
      if (daysDiff <= 7 && diffKg > 3) {
        reasons.push(`Thay đổi ${diffKg.toFixed(1)} kg (>3 kg) trong ${daysDiff} ngày`)
      }
      if (daysDiff <= 30 && diffKg > 10) {
        reasons.push(`Thay đổi ${diffKg.toFixed(1)} kg (>10 kg) trong ${daysDiff} ngày`)
      }

      if (reasons.length > 0 && !flaggedRef) {
        flaggedRef = {
          date: ref.date,
          weightKg: ref.weightKg!,
          diffKg: Math.round(diffKg * 10) / 10,
          percentDiff: Math.round(percentDiff * 10) / 10,
          daysDiff
        }
        break
      }
    }

    if (!flaggedRef) return null
    return {
      code: 'ABNORMAL_WEIGHT_CHANGE',
      message: `Biến động cân nặng bất thường (${flaggedRef.diffKg} kg / ${flaggedRef.percentDiff}% so với ngày ${flaggedRef.date}). Vui lòng xác nhận nếu số liệu chính xác.`,
      referenceDate: flaggedRef.date,
      referenceWeightKg: flaggedRef.weightKg,
      diffKg: flaggedRef.diffKg,
      percentDiff: flaggedRef.percentDiff,
      daysDiff: flaggedRef.daysDiff,
      reasons: [...new Set(reasons)]
    }
  }

  private computeLinearTrend(points: Array<{ date: string; weightKg: number }>) {
    if (points.length < 2) return null
    const startMs = Date.parse(`${points[0].date}T00:00:00Z`)
    const xs = points.map((p) => (Date.parse(`${p.date}T00:00:00Z`) - startMs) / 86400000)
    const ys = points.map((p) => p.weightKg)
    const n = xs.length
    const meanX = xs.reduce((s, x) => s + x, 0) / n
    const meanY = ys.reduce((s, y) => s + y, 0) / n
    let num = 0
    let den = 0
    for (let i = 0; i < n; i++) {
      num += (xs[i] - meanX) * (ys[i] - meanY)
      den += (xs[i] - meanX) ** 2
    }
    const slope = den === 0 ? 0 : num / den
    const intercept = meanY - slope * meanX
    return xs.map((x) => Math.round((intercept + slope * x) * 10) / 10)
  }

  async updateWeight(
    userId: string,
    payload: { date: string; weightKg: number; note?: string; confirmAbnormalChange?: boolean }
  ) {
    const date = this.normalizeDate(payload.date)
    const weightKg = Number(payload.weightKg)
    if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
      throw new ErrorWithStatus({
        message: 'Cân nặng phải từ 25 đến 300 kg (25–300 kg)',
        status: HTTP_STATUS.UNPROCESSABLE_ENTITY
      })
    }
    const note = typeof payload.note === 'string' ? payload.note.trim().slice(0, 300) : undefined

    const existingLogs = await databaseService.dailyHealthLogs
      .find({ userId: new ObjectId(userId), weightKg: { $exists: true } }, { projection: { date: 1, weightKg: 1 } })
      .sort({ date: 1 })
      .toArray()

    const abnormalWarning = this.detectAbnormalWeightChange(existingLogs, date, weightKg)
    if (abnormalWarning && payload.confirmAbnormalChange !== true) {
      throw Object.assign(
        new ErrorWithStatus({
          message: abnormalWarning.message,
          status: HTTP_STATUS.CONFLICT
        }),
        {
          requiresConfirmation: true,
          warning: abnormalWarning
        }
      )
    }

    let updatedProfile: HealthProfile | undefined
    let updatedMetrics: ReturnType<typeof calculateHealthMetrics> | undefined

    await databaseService.withTransaction(async (session) => {
      const user = await this.getUserOrThrow(userId, session)
      await this.ensureDay(user, date, session)
      await databaseService.dailyHealthLogs.updateOne(
        { userId: user._id!, date },
        {
          $set: {
            weightKg,
            weightRecordedAt: new Date(),
            ...(note !== undefined ? { weightNote: note } : {})
          },
          $currentDate: { updatedAt: true }
        },
        { session }
      )
      // Sửa số cân của ngày cũ không được thay cân hiện tại của hồ sơ.
      const newerWeight = await databaseService.dailyHealthLogs.findOne(
        { userId: user._id!, date: { $gt: date }, weightKg: { $exists: true } },
        { session }
      )
      if (!user.healthProfile || newerWeight) {
        updatedProfile = user.healthProfile
        return
      }

      const healthConfig = await settingsService.getHealthConfig(session)
      const todayVN = this.normalizeDate(new Date())
      const activeProfile = user.healthProfile

      const metrics = calculateHealthMetrics({ ...activeProfile, weightKg }, healthConfig)
      let pendingGoalChange = activeProfile.pendingGoalChange
      if (pendingGoalChange) {
        const pendingMetrics = calculateHealthMetrics(
          { ...activeProfile, weightKg, goal: pendingGoalChange.goal },
          healthConfig
        )
        pendingGoalChange = {
          ...pendingGoalChange,
          targetCalories: pendingMetrics.targetCalories,
          exactTargetCalories: pendingMetrics.exactMetrics.targetCalories,
          targetAdjustedToBmr: pendingMetrics.targetAdjustedToBmr,
          macroDistribution: pendingMetrics.macroDistribution
        }
      }

      const profile: HealthProfile = {
        ...activeProfile,
        weightKg,
        ...metrics,
        ...(pendingGoalChange ? { pendingGoalChange } : {}),
        version: (activeProfile.version || 0) + 1,
        calculatedAt: new Date()
      }
      updatedProfile = profile
      updatedMetrics = metrics

      await databaseService.users.updateOne(
        { _id: user._id },
        { $set: { healthProfile: profile }, $currentDate: { updated_at: true } },
        { session }
      )
      await this.ensureDay(user, todayVN, session)
      await databaseService.dailyHealthLogs.updateOne(
        { userId: user._id!, date: todayVN },
        {
          $set: { targetSnapshot: { calories: profile.targetCalories!, nutrition: profile.macroDistribution } },
          $push: { profileChanges: { changedAt: new Date(), reason: 'WeightUpdate', profileSnapshot: profile } },
          $currentDate: { updatedAt: true }
        },
        { session }
      )
    })
    return {
      date,
      weightKg,
      ...(note !== undefined ? { note } : {}),
      ...(updatedProfile ? { profile: updatedProfile } : {}),
      ...(updatedMetrics ? { metrics: updatedMetrics, safetyWarning: updatedMetrics.safetyWarning } : {})
    }
  }

  async getWeightHistory(userId: string, range?: '30d' | '3m' | 'all') {
    const user = await this.getUserOrThrow(userId)
    const days = await databaseService.dailyHealthLogs
      .find(
        { userId: new ObjectId(userId), weightKg: { $exists: true } },
        { projection: { date: 1, weightKg: 1, weightNote: 1 } }
      )
      .sort({ date: 1 })
      .toArray()

    const mapped = days
      .filter((day): day is typeof day & { weightKg: number } => typeof day.weightKg === 'number')
      .map((day) => ({
        date: day.date,
        weightKg: day.weightKg,
        note: day.weightNote || ''
      }))

    if (!range) {
      return mapped
    }

    const today = this.normalizeDate(new Date())
    const [y, m, d] = today.split('-').map(Number)
    let fromDate: string | null = null
    if (range === '30d') {
      fromDate = toLocalDate(new Date(Date.UTC(y, m - 1, d - 29, 12, 0, 0)))
    } else if (range === '3m') {
      fromDate = toLocalDate(new Date(Date.UTC(y, m - 1, d - 89, 12, 0, 0)))
    }

    const filtered = fromDate ? mapped.filter((item) => item.date >= fromDate!) : mapped
    const trend = this.computeLinearTrend(filtered)
    const series = filtered.map((item, idx) => ({
      ...item,
      ...(trend ? { trendWeightKg: trend[idx] } : {})
    }))

    const profile = user.healthProfile
    return {
      range,
      series,
      currentWeight: profile?.weightKg ?? mapped[mapped.length - 1]?.weightKg ?? null,
      targetWeight: profile?.targetWeightKg ?? null,
      goal: profile?.goal ?? null,
      metrics: profile
        ? {
            bmr: profile.bmr,
            tdee: profile.tdee,
            targetCalories: profile.targetCalories,
            targetAdjustedToBmr: profile.targetAdjustedToBmr,
            safetyWarning: profile.safetyWarning ?? null,
            exactMetrics: profile.exactMetrics,
            macroDistribution: profile.macroDistribution,
            pendingGoalChange: profile.pendingGoalChange ?? null
          }
        : null
    }
  }

  async getDailyCalories(userId: string) {
    const user = await this.getUserOrThrow(userId)
    const days = await databaseService.dailyHealthLogs.find({ userId: user._id! }).sort({ date: 1 }).toArray()
    const history = days.map((day) => ({
      date: day.date,
      targetCalories: day.targetSnapshot.calories,
      caloriesConsumed: day.meals.reduce((sum, meal) => sum + meal.caloriesConsumed, 0),
      entries: day.meals
    }))
    const pendingGoalChange = user.healthProfile?.pendingGoalChange || null
    return {
      targetCalories: user.healthProfile?.targetCalories || 0,
      pendingGoalChange,
      scheduleNotice: pendingGoalChange ? 'Mục tiêu mới sẽ bắt đầu áp dụng từ Thứ Hai tới' : null,
      history
    }
  }

  async getTodayCalories(userId: string) {
    const { targetCalories, history, pendingGoalChange, scheduleNotice } = await this.getDailyCalories(userId)
    const date = this.normalizeDate(new Date())
    const today = history.find((day) => day.date === date)
    return {
      date,
      pendingGoalChange,
      scheduleNotice,
      targetCalories: today?.targetCalories ?? targetCalories,
      caloriesConsumed: today?.caloriesConsumed || 0,
      entries: today?.entries || []
    }
  }
}

export default new TrackingService()
