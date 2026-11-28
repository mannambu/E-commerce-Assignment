import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ObjectId } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import User, { HealthProfile } from '../../src/models/schemas/User.schema'
import Food from '../../src/models/schemas/Food.schema'
import { calculateHealthMetrics, getCalendarWeekBoundsVN } from '../../src/utils/health'

test(
  'tracking activates scheduled targets atomically without depending on health endpoint calls',
  { timeout: 180000 },
  async (t) => {
    const repl = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
    process.env.DB_URI = repl.getUri()
    process.env.DB_NAME = `health_target_${new ObjectId()}`
    const db = (await import('../../src/services/database.services')).default
    const tracking = (await import('../../src/services/tracking.services')).default
    const users = (await import('../../src/services/user.services')).default
    t.after(async () => {
      await db.close()
      await repl.stop()
    })
    await db.connect()
    await db.dailyHealthLogs.createIndex({ userId: 1, date: 1 }, { unique: true })
    const week = getCalendarWeekBoundsVN()
    const base: HealthProfile = {
      gender: 'Male',
      age: 30,
      heightCm: 175,
      weightKg: 75,
      activityLevel: 'Moderate',
      goal: 'MaintainWeight',
      allergies: []
    }
    const oldMetrics = calculateHealthMetrics(base)
    const nextMetrics = calculateHealthMetrics({ ...base, goal: 'LoseFat' })
    const account = new User({
      _id: new ObjectId(),
      email: 'health@example.com',
      username: 'health',
      password: 'unused',
      healthProfile: {
        ...base,
        ...oldMetrics,
        version: 1,
        pendingGoalChange: {
          goal: 'LoseFat',
          effectiveFromDate: week.nextWeekStart,
          effectiveEndDate: week.nextWeekEnd,
          requestedAt: new Date(),
          targetCalories: nextMetrics.targetCalories,
          macroDistribution: nextMetrics.macroDistribution
        }
      }
    })
    await db.users.insertOne(account)
    const id = String(account._id)
    await t.test('current week retains old target and provides the exact schedule notice', async () => {
      await tracking.addManualCalories(id, { date: week.today, caloriesConsumed: 400, foodName: 'Lunch' })
      const today = await tracking.getTodayCalories(id)
      assert.equal(today.targetCalories, oldMetrics.targetCalories)
      assert.equal(today.scheduleNotice, 'Mục tiêu mới sẽ bắt đầu áp dụng từ Thứ Hai tới')
      assert.equal(today.pendingGoalChange!.effectiveFromDate, week.nextWeekStart)
      assert.equal(today.caloriesConsumed, 400)
    })
    await t.test('seven-day suggestions select the target separately on both sides of Monday', async (st) => {
      st.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-27T10:00:00+07:00').getTime() })
      await db.users.updateOne(
        { _id: account._id },
        { $set: { 'healthProfile.pendingGoalChange.effectiveFromDate': '2026-11-30' } }
      )
      await db.foods.insertOne(
        new Food({
          name: 'Test meal',
          description: 'Test',
          images: [],
          price: 50000,
          calories: 500,
          nutrition: { protein: 30, carb: 50, fat: 20 },
          ingredients: [],
          tags: [],
          stock: 100,
          isActive: true
        })
      )
      const result = await users.recommendMeals(id, 7)
      assert.ok(result.plans.some((plan) => plan.date < '2026-11-30'))
      assert.ok(result.plans.some((plan) => plan.date >= '2026-11-30'))
      for (const plan of result.plans)
        assert.equal(
          plan.targetCalories,
          plan.date < '2026-11-30' ? oldMetrics.targetCalories : nextMetrics.targetCalories
        )
    })

    await t.test('due target is activated once by concurrent tracking reads and updates today snapshot', async () => {
      await db.users.updateOne(
        { _id: account._id },
        { $set: { 'healthProfile.pendingGoalChange.effectiveFromDate': week.today } }
      )
      const results = await Promise.all([tracking.getTodayCalories(id), tracking.getTodayCalories(id)])
      for (const result of results) {
        assert.equal(result.targetCalories, nextMetrics.targetCalories)
        assert.equal(result.scheduleNotice, null)
        assert.equal(result.pendingGoalChange, null)
        assert.equal(result.caloriesConsumed, 400)
      }
      const profile = (await db.users.findOne({ _id: account._id }))!.healthProfile!
      assert.equal(profile.version, 2)
      assert.equal(profile.goal, 'LoseFat')
      assert.equal(profile.pendingGoalChange, undefined)
      const day = (await db.dailyHealthLogs.findOne({ userId: account._id, date: week.today }))!
      assert.equal(day.profileChanges.filter((event) => event.reason === 'GoalActivated').length, 1)
      assert.equal((await users.getHealthMetrics(id)).targetCalories, nextMetrics.targetCalories)
      assert.equal((await db.users.findOne({ _id: account._id }))!.healthProfile!.version, 2)
    })
    await t.test('activation rolls back profile when writing history fails', async (st) => {
      await db.users.updateOne(
        { _id: account._id },
        {
          $set: {
            healthProfile: {
              ...account.healthProfile!,
              pendingGoalChange: { ...account.healthProfile!.pendingGoalChange!, effectiveFromDate: week.today }
            }
          }
        }
      )
      const collection = db.dailyHealthLogs
      st.mock.getter(db, 'dailyHealthLogs', () => collection)
      const original = collection.updateOne.bind(collection)
      st.mock.method(collection, 'updateOne', async (...args: Parameters<typeof original>) => {
        if ('$push' in args[1]) throw new Error('History unavailable')
        return original(...args)
      })
      await assert.rejects(tracking.getTodayCalories(id), /History unavailable/)
      assert.equal((await db.users.findOne({ _id: account._id }))!.healthProfile!.goal, 'MaintainWeight')
    })
  }
)
