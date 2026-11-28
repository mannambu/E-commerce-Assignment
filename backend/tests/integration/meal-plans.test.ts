import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ObjectId } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import express from 'express'
import bcrypt from 'bcryptjs'
import { AddressInfo } from 'node:net'
import User, { UserRole } from '../../src/models/schemas/User.schema'
import Food from '../../src/models/schemas/Food.schema'
import { toLocalDate, MealSlot } from '../../src/models/schemas/common'
import { suggestDay, foodAllowed } from '../../src/utils/menu'

test('saved menus reuse catalog, health profile and checkout locking', { timeout: 180000 }, async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
  process.env.DB_URI = repl.getUri()
  process.env.DB_NAME = `menus_${new ObjectId()}`
  process.env.JWT_SECRET_ACCESS_TOKEN = 'menu-access-test'
  process.env.JWT_SECRET_REFRESH_TOKEN = 'menu-refresh-test'
  const db = (await import('../../src/services/database.services')).default
  const plans = (await import('../../src/services/meal-plans.services')).default
  const carts = (await import('../../src/services/cart.services')).default
  t.after(async () => {
    await db.close()
    await repl.stop()
  })
  await db.connect()
  const user = new User({
    _id: new ObjectId(),
    email: 'menu@example.com',
    password: 'unused',
    healthProfile: {
      gender: 'Male',
      age: 30,
      heightCm: 175,
      weightKg: 75,
      activityLevel: 'Moderate',
      goal: 'MaintainWeight',
      allergies: ['Shellfish'],
      targetCalories: 2000
    }
  })
  const other = new User({ _id: new ObjectId(), email: 'other@example.com', password: 'unused' })
  const admin = new User({ _id: new ObjectId(), email: 'admin@example.com', password: 'unused', role: UserRole.ADMIN })
  await db.users.insertMany([user, other, admin])
  const users = (await import('../../src/services/user.services')).default
  await db.users.updateOne({ _id: user._id }, { $set: { password: await bcrypt.hash('Menu12345', 4) } })
  const tokens = await users.login({ identifier: user.email, password: 'Menu12345' })
  const app = express()
  app.use(express.json())
  app.use('/meal-plans', (await import('../../src/routes/meal-plans.routes')).default)
  app.use((await import('../../src/middlewares/errors.middlewares')).defaultErrorHandler)
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/meal-plans`
  const foods = Array.from(
    { length: 16 },
    (_, i) =>
      new Food({
        _id: new ObjectId(),
        name: `Meal ${i}`,
        description: 'Test',
        images: [],
        calories: 500,
        nutrition: { protein: 37.5, carb: 50, fat: 50 / 3 },
        price: 50000,
        stock: 100,
        tags: [],
        ingredients: [],
        isActive: true
      })
  )
  await db.foods.insertMany(foods)
  const uid = String(user._id)
  const slots: MealSlot[] = ['Breakfast', 'Lunch', 'Dinner', 'Snack']
  const selections = Array.from({ length: 7 }, (_, day) => ({
    date: toLocalDate(new Date(Date.now() + (day + 1) * 86400000)),
    meals: slots.map((slot, index) => ({ slot, foodId: String(foods[(day * 4 + index) % 14]._id), quantity: 1 }))
  }))
  await t.test('suggestions enforce weekly repeats, stock and allergy safety without hiding shortages', () => {
    const counts = new Map<string, number>()
    const days = Array.from({ length: 7 }, () => suggestDay(foods, 2000, counts, true))
    assert.ok([...counts.values()].every((count) => count <= 2))
    assert.ok(days.every((day) => !day.insufficientFoods))
    const short = suggestDay([{ ...foods[0], stock: 1, reservedStock: 1 }], 2000, new Map(), true)
    assert.equal(short.insufficientFoods, true)
    assert.equal(short.approximate, true)
    assert.ok(short.meals.every((meal) => meal.food === null))
    assert.equal(
      foodAllowed({ ...foods[0], ingredients: [{ name: 'Shrimp', allergyTags: ['Shellfish'] }] }, ['shellfish']),
      false
    )
  })
  const saved = await plans.save(uid, { days: selections })
  const id = String(saved._id)
  await t.test('HTTP routes enforce authentication and validate malformed payloads', async () => {
    assert.equal((await fetch(url)).status, 401)
    const headers = { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' }
    assert.equal((await fetch(`${url}/${id}`, { headers })).status, 200)
    assert.equal((await fetch(`${url}?page=0`, { headers })).status, 422)
    assert.equal((await fetch(url, { method: 'POST', headers, body: '{}' })).status, 422)
    const created = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ days: [selections[0]] }) })
    assert.equal(created.status, 201)
    // Remove just this test's extra draft so the following count remains explicit.
    const body = (await created.json()) as { result: { _id: string } }
    await db.mealPlans.deleteOne({ _id: new ObjectId(body.result._id) })
  })
  await t.test('saved menu has stable meal IDs and accurate totals; ownership is enforced', async () => {
    assert.equal(saved.days.length, 7)
    assert.equal(saved.days[0].totalCalories, 2000)
    assert.equal(saved.days[0].approximate, false)
    assert.equal((await plans.list(uid, 1, 20)).total, 1)
    await assert.rejects(plans.get(String(other._id), id), { status: 404 })
    await assert.rejects(plans.get(String(admin._id), id), { status: 403 })
  })
  await t.test('target confirmation, allergy, stock, repeat and dates are validated before any save', async () => {
    const day = structuredClone(selections[0])
    day.meals[0].quantity = 3
    await assert.rejects(plans.save(uid, { days: [day] }), { status: 409, requiresConfirmation: true })
    const confirmed = await plans.save(uid, { days: [day], confirmOutsideTarget: true })
    assert.equal(confirmed.days[0].outsideTarget, true)
    const repeat = structuredClone(selections)
    repeat[1].meals[0].foodId = repeat[0].meals[0].foodId
    await assert.rejects(plans.save(uid, { days: repeat }), { status: 422 })
    await db.foods.updateOne({ _id: foods[0]._id }, { $set: { reservedStock: 100 } })
    await assert.rejects(plans.save(uid, { days: selections }), { status: 409 })
    await db.foods.updateOne(
      { _id: foods[0]._id },
      { $set: { reservedStock: 0, ingredients: [{ name: 'Shrimp', allergyTags: ['Shellfish'] }] } }
    )
    await assert.rejects(plans.save(uid, { days: selections }), { status: 409 })
    await db.foods.updateOne({ _id: foods[0]._id }, { $set: { ingredients: [] } })
  })
  await t.test('concurrent draft edits win once and checkout locks further changes', async () => {
    const changed = structuredClone(selections)
    changed[0].meals[0].foodId = String(foods[15]._id)
    const results = await Promise.allSettled([
      plans.save(uid, { days: changed, version: 0 }, id),
      plans.save(uid, { days: selections, version: 0 }, id)
    ])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    const plan = await plans.get(uid, id)
    const meal = plan.days[0].meals[0]
    assert.equal(String(meal._id), String(saved.days[0].meals[0]._id))
    await carts.addItem(uid, {
      itemId: String(meal.foodId),
      quantity: 1,
      deliveryDate: plan.days[0].date,
      mealSlot: meal.slot,
      mealPlanId: id,
      mealPlanItemId: String(meal._id)
    })
    const cart = (await db.carts.findOne({ userId: user._id }))!
    await db.withTransaction((session) =>
      carts.finishCheckout(uid, cart._id!, cart.version, cart.items, new ObjectId(), session)
    )
    await assert.rejects(plans.save(uid, { days: changed, version: 2 }, id), { status: 409 })
    assert.equal((await plans.get(uid, id)).status, 'Ordered')
  })
})
