import { ObjectId } from 'mongodb'
import database from './database.services'
import tracking from './tracking.services'
import type MealPlan from '~/models/schemas/MealPlan.schema'
import { ErrorWithStatus } from '~/models/Errors'
import { MealSlot, toLocalDate } from '~/models/schemas/common'
import { foodAllowed, mealRatios, menuTotals } from '~/utils/menu'
import { AccountStatus, UserRole } from '~/models/schemas/User.schema'

type Selection = { date: string; meals: Array<{ foodId: string; slot: MealSlot; quantity: number }> }
const fail = (status: number, message: string): never => {
  throw new ErrorWithStatus({ status, message })
}
class MealPlansService {
  private describe(plan: MealPlan) {
    return {
      ...plan,
      days: plan.days.map((day) => ({
        ...day,
        ...menuTotals(day.meals, day.targetCalories ?? plan.healthProfileSnapshot.targetCalories ?? 0)
      }))
    }
  }
  private async customer(userId: string) {
    if (!ObjectId.isValid(userId)) fail(403, 'Không có quyền')
    if (
      !(await database.users.findOne({
        _id: new ObjectId(userId),
        role: UserRole.CUSTOMER,
        account_status: AccountStatus.ACTIVE
      }))
    )
      fail(403, 'Chỉ Customer được quản lý thực đơn của mình')
  }
  async get(userId: string, id: string) {
    await this.customer(userId)
    if (!ObjectId.isValid(id)) fail(400, 'Mã thực đơn không hợp lệ')
    const plan = await database.mealPlans.findOne({ _id: new ObjectId(id), userId: new ObjectId(userId) })
    if (!plan) fail(404, 'Không tìm thấy thực đơn')
    return this.describe(plan!)
  }
  async list(userId: string, page: number, limit: number) {
    await this.customer(userId)
    const filter = { userId: new ObjectId(userId) }
    const [plans, total] = await Promise.all([
      database.mealPlans
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      database.mealPlans.countDocuments(filter)
    ])
    return { items: plans.map((plan) => this.describe(plan)), page, limit, total }
  }
  async save(
    userId: string,
    input: { days: Selection[]; confirmOutsideTarget?: boolean; version?: number },
    id?: string
  ) {
    await this.customer(userId)
    const days = input?.days
    if (!Array.isArray(days) || ![1, 7].includes(days.length)) fail(422, 'Thực đơn phải có 1 hoặc 7 ngày')
    if (input.confirmOutsideTarget !== undefined && typeof input.confirmOutsideTarget !== 'boolean')
      fail(422, 'confirmOutsideTarget phải là boolean')
    if (id && (!ObjectId.isValid(id) || !Number.isSafeInteger(input.version) || input.version! < 0))
      fail(422, 'Cần mã thực đơn và version hợp lệ')
    const now = new Date(),
      today = toLocalDate(now)
    let previous = ''
    for (const day of days) {
      try {
        if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) throw new Error()
        toLocalDate(day.date)
      } catch {
        fail(422, 'Ngày thực đơn không hợp lệ')
      }
      if (
        day.date < today ||
        (previous &&
          new Date(`${day.date}T00:00:00Z`).getTime() - new Date(`${previous}T00:00:00Z`).getTime() !== 86400000)
      )
        fail(422, 'Ngày phải liên tiếp, theo thứ tự và không trong quá khứ')
      previous = day.date
      if (!Array.isArray(day.meals) || day.meals.length !== 4 || new Set(day.meals.map((m) => m?.slot)).size !== 4)
        fail(422, 'Mỗi ngày phải đủ 4 bữa khác nhau')
      for (const meal of day.meals)
        if (
          !meal ||
          !ObjectId.isValid(meal.foodId) ||
          !Object.keys(mealRatios).includes(meal.slot) ||
          !Number.isSafeInteger(meal.quantity) ||
          meal.quantity < 1 ||
          meal.quantity > 20
        )
          fail(422, 'Món, bữa hoặc số lượng không hợp lệ')
    }
    const user = await tracking.getEffectiveHealthUser(userId)
    if (!user.healthProfile?.targetCalories) fail(409, 'Cần hoàn thiện hồ sơ sức khỏe trước')
    return database.withTransaction(async (session) => {
      const key = { _id: id ? new ObjectId(id) : new ObjectId(), userId: new ObjectId(userId) }
      const existing = id ? await database.mealPlans.findOne(key, { session }) : null
      if (id && !existing) fail(404, 'Không tìm thấy thực đơn')
      if (existing && ((existing.status && existing.status !== 'Draft') || (existing.version ?? 0) !== input.version))
        fail(409, 'Thực đơn đã đặt hoặc đã thay đổi; không được ghi đè')
      const foods = await database.foods
        .find({ _id: { $in: days.flatMap((d) => d.meals.map((m) => new ObjectId(m.foodId))) } }, { session })
        .toArray()
      const byId = new Map(foods.map((f) => [String(f._id), f]))
      const counts = new Map<string, number>(),
        quantities = new Map<string, number>()
      const current = await database.users.findOne(
        { _id: new ObjectId(userId), role: UserRole.CUSTOMER, account_status: AccountStatus.ACTIVE },
        { session }
      )
      if (!current?.healthProfile?.targetCalories) fail(409, 'Hồ sơ hoặc tài khoản đã thay đổi')
      const profile = current!.healthProfile!
      const prepared = days.map((day) => {
        const target =
          profile.pendingGoalChange && day.date >= profile.pendingGoalChange.effectiveFromDate
            ? profile.pendingGoalChange.targetCalories
            : profile.targetCalories!
        const meals = day.meals.map((choice) => {
          const food = byId.get(choice.foodId)
          if (!food?.isActive || !foodAllowed(food, profile.allergies))
            fail(409, 'Món không còn bán hoặc không phù hợp dị ứng')
          const used = (counts.get(choice.foodId) || 0) + 1
          const quantity = (quantities.get(choice.foodId) || 0) + choice.quantity
          if (days.length === 7 && used > 2) fail(422, 'Mỗi món chỉ lặp tối đa 2 lần trong tuần')
          if (quantity > food!.stock - (food!.reservedStock || 0)) fail(409, 'Không đủ tồn khả dụng cho thực đơn')
          counts.set(choice.foodId, used)
          quantities.set(choice.foodId, quantity)
          const old = existing?.days.find((d) => d.date === day.date)?.meals.find((m) => m.slot === choice.slot)
          if (old && !old.foodId.equals(food!._id!) && Math.abs(food!.calories - old.calories) > old.calories * 0.15)
            fail(422, 'Món thay phải trong ±15% calo món gốc')
          return {
            _id: old?._id || new ObjectId(),
            foodId: food!._id!,
            foodName: food!.name,
            slot: choice.slot,
            quantity: choice.quantity,
            calories: food!.calories,
            nutrition: food!.nutrition,
            price: food!.price
          }
        })
        const totals = menuTotals(meals, target)
        if (totals.outsideTarget && !input.confirmOutsideTarget)
          throw Object.assign(
            new ErrorWithStatus({ status: 409, message: 'Năng lượng ngoài ±10% Target; xác nhận giữ lựa chọn' }),
            { requiresConfirmation: true, date: day.date, ...totals }
          )
        return {
          date: day.date,
          meals,
          targetCalories: target,
          approximate: totals.approximate,
          warnings: totals.warnings
        }
      })
      const plan: MealPlan = {
        ...key,
        startDate: days[0].date,
        durationDays: days.length as 1 | 7,
        healthProfileSnapshot: profile,
        days: prepared,
        status: 'Draft',
        version: existing ? (existing.version ?? 0) + 1 : 0,
        createdAt: existing?.createdAt || now,
        updatedAt: now
      }
      if (existing) {
        const fields = { ...plan }
        delete fields._id
        const result = await database.mealPlans.updateOne(
          {
            ...key,
            version: existing.version === undefined ? { $exists: false } : existing.version,
            status: existing.status === undefined ? { $exists: false } : 'Draft'
          },
          { $set: fields },
          { session }
        )
        if (!result.matchedCount) fail(409, 'Thực đơn đã thay đổi')
      } else await database.mealPlans.insertOne(plan, { session })
      return this.describe(plan)
    })
  }
}
export default new MealPlansService()
