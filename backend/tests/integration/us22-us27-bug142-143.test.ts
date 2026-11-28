import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AddressInfo } from 'node:net'
import express from 'express'
import bcrypt from 'bcryptjs'
import ExcelJS from 'exceljs'
import { MongoClient, ObjectId } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import User, { AccountStatus, UserRole } from '../../src/models/schemas/User.schema'
import { createSchemaIndexes } from '../../src/models/schema-indexes'

test('US-22, US-27, BUG-142 & BUG-143 E2E API verification on isolated replica set', { timeout: 180000 }, async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
  process.env.DB_URI = repl.getUri()
  process.env.DB_NAME = `us22_27_142_${new ObjectId()}`
  process.env.JWT_SECRET_ACCESS_TOKEN = 'us22-access-secret'
  process.env.JWT_SECRET_REFRESH_TOKEN = 'us22-refresh-secret'

  const mongo = new MongoClient(process.env.DB_URI)
  const db = (await import('../../src/services/database.services')).default
  const users = (await import('../../src/services/user.services')).default
  const inventory = (await import('../../src/services/inventory.services')).default

  t.after(async () => {
    await db.close()
    await mongo.close()
    await repl.stop()
  })

  await db.connect()
  await createSchemaIndexes(mongo.db(process.env.DB_NAME))

  const password = 'Verify123456!'
  const hash = await bcrypt.hash(password, 4)
  const customerId = new ObjectId()
  const adminId = new ObjectId()
  const managerId = new ObjectId()

  await db.users.insertMany([
    new User({
      _id: adminId,
      email: 'admin@verify.test',
      username: 'verify_admin',
      password: hash,
      role: UserRole.ADMIN,
      account_status: AccountStatus.ACTIVE
    }),
    new User({
      _id: managerId,
      email: 'manager@verify.test',
      username: 'verify_manager',
      password: hash,
      role: UserRole.MANAGER,
      account_status: AccountStatus.ACTIVE
    }),
    new User({
      _id: customerId,
      email: 'customer@verify.test',
      username: 'verify_customer',
      password: hash,
      role: UserRole.CUSTOMER,
      account_status: AccountStatus.ACTIVE,
      healthProfile: {
        gender: 'Female',
        age: 28,
        heightCm: 162,
        weightKg: 50,
        targetWeightKg: 48,
        activityLevel: 'Sedentary',
        goal: 'LoseFat',
        allergies: ['Shellfish'],
        dietaryRestrictions: []
      }
    })
  ])

  const adminToken = (await users.login({ identifier: 'admin@verify.test', password })).access_token
  const managerToken = (await users.login({ identifier: 'manager@verify.test', password })).access_token
  const customerToken = (await users.login({ identifier: 'customer@verify.test', password })).access_token

  const app = express()
  app.use(express.json())
  app.use('/users', (await import('../../src/routes/users.routes')).default)
  app.use('/tracking', (await import('../../src/routes/tracking.routes')).default)
  app.use('/foods', (await import('../../src/routes/foods.routes')).default)
  app.use('/orders', (await import('../../src/routes/orders.routes')).default)
  app.use('/workspace/finance', (await import('../../src/routes/finance.routes')).default)
  app.use((await import('../../src/middlewares/errors.middlewares')).defaultErrorHandler)

  const server = app.listen(0, '127.0.0.1')
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((err) => (err ? reject(err) : resolve()))
      })
  )
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const api = async (method: string, path: string, body?: unknown, token: string | null = customerToken) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    const contentType = res.headers.get('content-type') || ''
    const parsed = contentType.includes('application/json') ? await res.json() : await res.arrayBuffer()
    return { status: res.status, body: parsed, headers: res.headers }
  }

  await t.test('US-22: weight validation (25-300kg), same-day dedupe, abnormal guard, BMR floor & mid-week goal deferral', async () => {
    // 1. Out-of-range weights -> 422
    for (const bad of [0, -5, 24.9, 300.1, 500]) {
      const badRes = await api('PUT', '/tracking/weight', { weightKg: bad })
      assert.equal(badRes.status, 422, `weight ${bad} should return 422`)
    }

    // 2. First weight entry (2 days ago) + same-day deduplication today
    const twoDaysAgo = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
      new Date(Date.now() - 2 * 86400000)
    )
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date())

    assert.equal((await api('PUT', '/tracking/weight', { date: twoDaysAgo, weightKg: 50, note: 'Ban đầu' })).status, 200)
    assert.equal((await api('PUT', '/tracking/weight', { date: today, weightKg: 49, note: 'Sáng' })).status, 200)
    const dedupe = await api('PUT', '/tracking/weight', { date: today, weightKg: 48.5, note: 'Chiều' })
    assert.equal(dedupe.status, 200)
    assert.equal(dedupe.body.result.weightKg, 48.5)
    assert.equal(dedupe.body.result.metrics.exactMetrics.bmr, 1196.5)

    await db.settings.updateOne(
      { _id: 'commerce' },
      { $set: { 'healthConfig.loseFatDeficitPercent': 20 } },
      { upsert: true }
    )
    const floorCheck = await api('PUT', '/tracking/weight', {
      date: today,
      weightKg: 48,
      note: 'Kiểm tra sàn BMR với thâm hụt 20%'
    })
    assert.equal(floorCheck.status, 200)
    assert.equal(floorCheck.body.result.metrics.targetCalories, floorCheck.body.result.metrics.bmr)
    assert.match(floorCheck.body.result.safetyWarning, /BMR/)
    await db.settings.deleteOne({ _id: 'commerce' })

    const hist = await api('GET', '/tracking/weight-history?range=30d')
    assert.equal(hist.status, 200)
    assert.equal(hist.body.result.series.length, 2)
    assert.equal(hist.body.result.series[1].weightKg, 48)
    assert.equal(hist.body.result.series[1].note, 'Kiểm tra sàn BMR với thâm hụt 20%')

    // 3. Abnormal drop (>5% in 7 days: 48 -> 44) requires confirmation then succeeds
    const abn = await api('PUT', '/tracking/weight', { date: today, weightKg: 44 })
    assert.equal(abn.status, 409)
    assert.equal(abn.body.requiresConfirmation, true)

    const abnConfirmed = await api('PUT', '/tracking/weight', {
      date: today,
      weightKg: 44,
      confirmAbnormalChange: true
    })
    assert.equal(abnConfirmed.status, 200)

    // 4. Mid-week goal change with active weekly order schedules pendingGoalChange for next Mon-Sun cycle
    await db.orders.insertOne({
      _id: new ObjectId(),
      userId: customerId,
      orderCode: 'FB-WEEKLY-TEST',
      packageType: 'WEEKLY_7D',
      deliveries: [],
      subtotal: 100000,
      shippingFee: 15000,
      grandTotal: 115000,
      status: 'Confirmed',
      statusHistory: [],
      deliveryAddress: 'HCM',
      note: '',
      payment: { method: 'COD', status: 'Pending' },
      inventoryHold: { status: 'Committed', items: [] },
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const goalRes = await api('POST', '/users/health-profile', {
      gender: 'Female',
      age: 28,
      heightCm: 162,
      weightKg: 44,
      activityLevel: 'Sedentary',
      goal: 'GainMuscle',
      allergies: ['Shellfish']
    })
    assert.equal(goalRes.status, 200)
    assert.equal(goalRes.body.result.profile.goal, 'LoseFat')
    assert.equal(goalRes.body.result.pendingGoalChange.goal, 'GainMuscle')
    assert.equal(goalRes.body.result.goalChangeScheduled, true)
  })

  await t.test('US-27: Atwater boundary, Optimistic Locking PUT 409, RBAC 403, Soft-hide & audit', async () => {
    const baseFood = {
      name: 'Ức gà áp chảo kiểm thử',
      description: 'Món kiểm thử Atwater và optimistic lock',
      images: ['https://example.test/chicken.jpg'],
      price: 85000,
      cost_price: 40000,
      calories: 385, // Formula: 4*40 + 4*30 + 9*10 = 160 + 120 + 90 = 370 (diff = 15/370 = 4.05% <= 10%)
      nutrition: { protein: 40, carb: 30, fat: 10 },
      ingredients: [{ name: 'Ức gà', allergyTags: [] }],
      tags: ['HighProtein'],
      stock: 10,
      goalTags: ['GainMuscle']
    }

    // Non-admin rejected 403
    assert.equal((await api('POST', '/foods', baseFood, customerToken)).status, 403)
    assert.equal((await api('POST', '/foods', baseFood, managerToken)).status, 403)

    // Exact 10% Atwater deviation (370 + 37 = 407) passes without confirmation
    const exact10 = await api('POST', '/foods', { ...baseFood, calories: 407 }, adminToken)
    assert.equal(exact10.status, 201)

    // P=C=F=0 & calories != 0 -> 422 requiresConfirmation
    const zeroMacroMismatch = await api(
      'POST',
      '/foods',
      { ...baseFood, name: 'Zero macro', calories: 150, nutrition: { protein: 0, carb: 0, fat: 0 } },
      adminToken
    )
    assert.equal(zeroMacroMismatch.status, 422)
    assert.equal(zeroMacroMismatch.body.requiresConfirmation, true)

    // >10% mismatch without confirmation -> 422; with confirmCalorieMismatch: true -> 201 preserving declared calories
    const mismatchRes = await api('POST', '/foods', { ...baseFood, name: 'Món lệch', calories: 600 }, adminToken)
    assert.equal(mismatchRes.status, 422)
    assert.equal(mismatchRes.body.requiresConfirmation, true)

    const confirmedRes = await api(
      'POST',
      '/foods',
      { ...baseFood, name: 'Món lệch đã xác nhận', calories: 600, confirmCalorieMismatch: true },
      adminToken
    )
    assert.equal(confirmedRes.status, 201)
    assert.equal(confirmedRes.body.result.calories, 600)
    const createdFoodId = confirmedRes.body.result._id

    // PUT with matching version increments version; stale version returns 409 Conflict
    const putOk = await api(
      'PUT',
      `/foods/${createdFoodId}`,
      { ...baseFood, name: 'Món sửa v1', stock: 0, version: 0, confirmCalorieMismatch: true, calories: 600 },
      adminToken
    )
    assert.equal(putOk.status, 200)
    assert.equal(putOk.body.result.version, 1)

    // stock = 0 shows status 'oos'
    const getUpdated = await api('GET', `/foods/${createdFoodId}`, undefined, adminToken)
    assert.equal(getUpdated.status, 200)
    assert.equal(getUpdated.body.result.status, 'oos')

    const putStale = await api(
      'PUT',
      `/foods/${createdFoodId}`,
      { ...baseFood, name: 'Món cũ đè lên', version: 0 },
      adminToken
    )
    assert.equal(putStale.status, 409)

    // Link an order to createdFoodId -> references endpoint & soft-hide preserve doc
    await db.orders.insertOne({
      _id: new ObjectId(),
      userId: customerId,
      orderCode: 'FB-REF-01',
      packageType: 'Day',
      deliveries: [
        {
          _id: new ObjectId(),
          date: '2026-11-26',
          scheduledAt: new Date(),
          status: 'Pending',
          statusHistory: [{ status: 'Pending', changedAt: new Date() }],
          items: [
            {
              _id: new ObjectId(),
              foodId: new ObjectId(createdFoodId),
              foodName: 'Món sửa v1',
              quantity: 1,
              price: 85000,
              costPrice: 40000,
              costEstimated: false,
              calories: 600,
              nutrition: { protein: 40, carb: 30, fat: 10 },
              mealSlot: 'Lunch'
            }
          ],
          subtotal: 85000,
          shipping: { baseFee: 15000, extraFee: 0, totalFee: 15000, distanceKm: 2 },
          waivedShippingFee: 0,
          refundedAmount: 0
        }
      ],
      subtotal: 85000,
      shippingFee: 15000,
      grandTotal: 100000,
      status: 'Pending',
      statusHistory: [{ status: 'Pending', changedAt: new Date() }],
      deliveryAddress: 'HCM',
      note: '',
      payment: { method: 'COD', status: 'Pending' },
      inventoryHold: { status: 'Committed', items: [{ foodId: new ObjectId(createdFoodId), quantity: 1 }] },
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const refs = await api('GET', `/foods/${createdFoodId}/references`, undefined, adminToken)
    assert.equal(refs.status, 200)
    assert.equal(refs.body.result.referencedOrdersCount, 1)

    const del = await api('DELETE', `/foods/${createdFoodId}`, undefined, adminToken)
    assert.equal(del.status, 200)
    assert.equal(del.body.softHidden, true)
    assert.equal(del.body.referencedOrdersCount, 1)

    const hiddenStored = await db.foods.findOne({ _id: new ObjectId(createdFoodId) })
    assert.equal(hiddenStored?.isActive, false)

    const foodAudits = await db.auditLogs.countDocuments({ entityId: new ObjectId(createdFoodId) })
    assert.ok(foodAudits >= 3)
  })

  await t.test('BUG-142 & BUG-143: 24h Pending auto-cancel releases stock & async Finance XLSX export', async () => {
    const overdueFoodId = new ObjectId()
    await db.foods.insertOne({
      _id: overdueFoodId,
      name: 'Món test tự hủy 24h',
      normalizedName: 'mon test tu huy 24h',
      description: 'Test',
      images: ['https://example.test/a.jpg'],
      price: 50000,
      cost_price: 25000,
      calories: 300,
      nutrition: { protein: 20, carb: 30, fat: 10 },
      ingredients: [{ name: 'Gà', allergyTags: [] }],
      tags: [],
      goalTags: [],
      stock: 5,
      reservedStock: 0,
      rating: 0,
      reviewCount: 0,
      reviewVersion: 0,
      version: 0,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const overdueOrderId = new ObjectId()
    const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await db.orders.insertOne({
      _id: overdueOrderId,
      userId: customerId,
      orderCode: 'FB-OVERDUE-24H',
      packageType: 'Day',
      deliveries: [
        {
          _id: new ObjectId(),
          date: '2026-11-26',
          scheduledAt: oldTime,
          status: 'Pending',
          statusHistory: [{ status: 'Pending', changedAt: oldTime }],
          items: [
            {
              _id: new ObjectId(),
              foodId: overdueFoodId,
              foodName: 'Món test tự hủy 24h',
              quantity: 2,
              price: 50000,
              costPrice: 25000,
              costEstimated: false,
              calories: 300,
              nutrition: { protein: 20, carb: 30, fat: 10 },
              mealSlot: 'Lunch'
            }
          ],
          subtotal: 100000,
          shipping: { baseFee: 15000, extraFee: 0, totalFee: 15000, distanceKm: 1 },
          waivedShippingFee: 0,
          refundedAmount: 0
        }
      ],
      subtotal: 100000,
      shippingFee: 15000,
      grandTotal: 115000,
      status: 'Pending',
      statusHistory: [{ status: 'Pending', changedAt: oldTime }],
      deliveryAddress: 'HCM',
      note: '',
      payment: { method: 'COD', status: 'Pending' },
      inventoryHold: { status: 'Committed', items: [{ foodId: overdueFoodId, quantity: 2 }], committedAt: oldTime },
      version: 1,
      createdAt: oldTime,
      updatedAt: oldTime
    })

    // Run 24h auto-cancel twice to verify idempotency
    const cancelledCount1 = await inventory.cancelOverduePendingOrders(new Date())
    const cancelledCount2 = await inventory.cancelOverduePendingOrders(new Date())
    assert.equal(cancelledCount1, 1)
    assert.equal(cancelledCount2, 0)

    const updatedOrder = await db.orders.findOne({ _id: overdueOrderId })
    assert.equal(updatedOrder?.status, 'Cancelled')
    assert.equal(updatedOrder?.cancellationReason, 'Quá hạn xử lý')
    assert.equal(updatedOrder?.inventoryHold.status, 'Released')

    const restoredFood = await db.foods.findOne({ _id: overdueFoodId })
    assert.equal(restoredFood?.stock, 7) // 5 + 2 restored!

    const notif = await db.notifications.findOne({ eventKey: `pending-24h-timeout:${overdueOrderId}` })
    assert.ok(notif)

    // Finance Excel async export & RBAC check
    assert.equal(
      (await api('POST', '/workspace/finance/export', { from: '2026-11-01', to: '2026-11-30' }, customerToken)).status,
      403
    )

    const expStart = await api(
      'POST',
      '/workspace/finance/export',
      { from: '2026-11-01', to: '2026-11-30' },
      managerToken
    )
    assert.equal(expStart.status, 202)
    const jobId = expStart.body.result.jobId

    let ready = false
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100))
      const st = await api('GET', `/workspace/finance/export/${jobId}`, undefined, managerToken)
      if (st.body.result.ready) {
        ready = true
        break
      }
    }
    assert.equal(ready, true)

    const dl = await api('GET', `/workspace/finance/export/${jobId}/download`, undefined, managerToken)
    assert.equal(dl.status, 200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(dl.body as ArrayBuffer)
    assert.ok(workbook.getWorksheet('Tong quan'))
    assert.ok(workbook.getWorksheet('Chi tiet don COD'))
  })
})
