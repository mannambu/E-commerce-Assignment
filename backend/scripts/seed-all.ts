import { execFileSync } from 'child_process'
import { config } from 'dotenv'
import { MongoClient, ObjectId } from 'mongodb'
import path from 'path'
import { getDatabaseConfig } from '../src/utils/database-config'
import { hashPassword } from '../src/utils/crypto'
import User, { AccountStatus, UserRole } from '../src/models/schemas/User.schema'
import { DEFAULT_COMMERCE_RULES } from '../src/services/settings.services'

config()

function runChildSeed(scriptName: string) {
  const scriptPath = path.resolve(__dirname, scriptName)
  const tsxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  execFileSync(tsxBin, ['tsx', scriptPath], {
    cwd: path.resolve(__dirname, '..'),
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
}

async function seedAll() {
  console.log('🚀 Running FitBite idempotent full seed (seed:all)...')
  runChildSeed('seed-admin.ts')
  runChildSeed('seed-manager.ts')
  runChildSeed('seed-customer.ts')
  runChildSeed('seed-foods.ts')

  const { uri, dbName } = getDatabaseConfig()
  const client = new MongoClient(uri)

  try {
    await client.connect()
    const db = client.db(dbName)
    const users = db.collection<User>(process.env.DB_USERS_COLLECTION || 'users')
    const settings = db.collection<{ _id: string } & Record<string, unknown>>(
      process.env.DB_SETTINGS_COLLECTION || 'settings'
    )
    const foods = db.collection(process.env.DB_FOODS_COLLECTION || 'foods')
    const orders = db.collection(process.env.DB_ORDERS_COLLECTION || 'orders')
    const transactions = db.collection(process.env.DB_TRANSACTIONS_COLLECTION || 'transactions')
    const dailyLogs = db.collection(process.env.DB_DAILY_HEALTH_LOGS_COLLECTION || 'daily_health_logs')

    // 1. Seed Kitchen Staff & Delivery Staff idempotently
    const staffPassword = await hashPassword('Staff123456!')
    const staffAccounts: Array<{ email: string; username: string; role: UserRole }> = [
      { email: 'kitchen@fitbite.test', username: 'kitchen_staff', role: UserRole.KITCHEN },
      { email: 'delivery@fitbite.test', username: 'delivery_staff', role: UserRole.DELIVERY }
    ]
    for (const acc of staffAccounts) {
      const existing = await users.findOne({ $or: [{ email: acc.email }, { username: acc.username }] })
      if (!existing) {
        const userDoc = new User({
          email: acc.email,
          username: acc.username,
          password: staffPassword,
          role: acc.role,
          account_status: AccountStatus.ACTIVE
        })
        await users.insertOne(userDoc)
        console.log(`✅ Created ${acc.role}: ${acc.email}`)
      } else {
        console.log(`ℹ️ ${acc.role} already exists: ${existing.email}`)
      }
    }

    // 2. Seed Commerce & Health Settings idempotently
    await settings.updateOne(
      { _id: 'commerce' },
      { $setOnInsert: { ...DEFAULT_COMMERCE_RULES, updatedAt: new Date() } },
      { upsert: true }
    )
    console.log('✅ Verified default commerce & health settings')

    // 3. Seed sample COD orders & transaction idempotently for Manager & Finance E2E
    const customer = await users.findOne({ email: 'phuc.nguyen28102005p@hcmut.edu.vn' })
    const manager = await users.findOne({ role: UserRole.MANAGER })
    const deliveryStaff = await users.findOne({ email: 'delivery@fitbite.test' })
    const sampleFood = await foods.findOne({ name: 'Grilled Chicken Breast with Broccoli' })
    const salmonFood = await foods.findOne({ name: 'Salmon Fillet with Asparagus' })

    if (customer?._id && sampleFood?._id && salmonFood?._id) {
      const now = new Date()
      const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
      const tomorrow = new Date(now.getTime() + 86400000)
      const tomorrowKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(tomorrow)

      const pendingOrderId = new ObjectId()
      const pendingDeliveryId = new ObjectId()
      const pendingPrice = Number(sampleFood.price) || 89000
      const pendingCost = Number(sampleFood.cost_price ?? Math.round(pendingPrice * 0.5))

      await orders.updateOne(
        { orderCode: 'FB-SEED-COD-PENDING' },
        {
          $setOnInsert: {
            _id: pendingOrderId,
            userId: customer._id,
            orderCode: 'FB-SEED-COD-PENDING',
            packageType: 'Day',
            deliveries: [
              {
                _id: pendingDeliveryId,
                date: tomorrowKey,
                scheduledAt: tomorrow,
                status: 'Pending',
                statusHistory: [{ status: 'Pending', changedAt: now, reason: 'Đơn COD mẫu chờ xác nhận' }],
                items: [
                  {
                    _id: new ObjectId(),
                    foodId: sampleFood._id,
                    foodName: sampleFood.name,
                    image: sampleFood.images?.[0],
                    quantity: 2,
                    price: pendingPrice,
                    costPrice: pendingCost,
                    costEstimated: sampleFood.cost_price == null,
                    calories: Number(sampleFood.calories) || 380,
                    nutrition: sampleFood.nutrition || { protein: 40, carb: 25, fat: 8 },
                    mealSlot: 'Lunch'
                  }
                ],
                subtotal: pendingPrice * 2,
                shipping: { baseFee: 15000, extraFee: 0, totalFee: 15000, distanceKm: 3.2 },
                waivedShippingFee: 0,
                refundedAmount: 0
              }
            ],
            subtotal: pendingPrice * 2,
            shippingFee: 15000,
            grandTotal: pendingPrice * 2 + 15000,
            status: 'Pending',
            statusHistory: [{ status: 'Pending', changedAt: now, reason: 'Đơn COD mẫu mới tạo' }],
            deliveryAddress: customer.address || '268 Lý Thường Kiệt, Q.10, TP.HCM',
            note: 'Đơn COD mẫu dùng kiểm thử Manager Workspace',
            payment: {
              method: 'COD',
              status: 'Pending',
              codReconciliationRequired: true
            },
            inventoryHold: {
              status: 'Committed',
              items: [{ foodId: sampleFood._id, quantity: 2 }],
              committedAt: now
            },
            version: 1,
            createdAt: now,
            updatedAt: now
          }
        },
        { upsert: true }
      )

      const completedOrderId = new ObjectId()
      const completedDeliveryId = new ObjectId()
      const salmonPrice = Number(salmonFood.price) || 125000
      const salmonCost = Number(salmonFood.cost_price ?? 68000)
      const shippingFee = 15000
      const subtotal = salmonPrice
      const grandTotal = subtotal + shippingFee

      const completedResult = await orders.updateOne(
        { orderCode: 'FB-SEED-COD-COMPLETED' },
        {
          $setOnInsert: {
            _id: completedOrderId,
            userId: customer._id,
            orderCode: 'FB-SEED-COD-COMPLETED',
            packageType: 'Day',
            deliveries: [
              {
                _id: completedDeliveryId,
                date: todayKey,
                scheduledAt: now,
                assignedShipperId: deliveryStaff?._id,
                status: 'Completed',
                statusHistory: [
                  { status: 'Pending', changedAt: now },
                  { status: 'Confirmed', changedAt: now, actorId: manager?._id },
                  { status: 'Completed', changedAt: now, actorId: deliveryStaff?._id, reason: 'Đã giao & thu COD' }
                ],
                deliveryResult: {
                  status: 'Completed',
                  actorId: deliveryStaff?._id || customer._id,
                  recordedAt: now,
                  requestVersion: 1,
                  codCollectedAmount: grandTotal,
                  codExpectedAmount: grandTotal,
                  codDifference: 0
                },
                items: [
                  {
                    _id: new ObjectId(),
                    foodId: salmonFood._id,
                    foodName: salmonFood.name,
                    image: salmonFood.images?.[0],
                    quantity: 1,
                    price: salmonPrice,
                    costPrice: salmonCost,
                    costEstimated: salmonFood.cost_price == null,
                    calories: Number(salmonFood.calories) || 420,
                    nutrition: salmonFood.nutrition || { protein: 40, carb: 15, fat: 20 },
                    mealSlot: 'Dinner'
                  }
                ],
                subtotal,
                shipping: { baseFee: shippingFee, extraFee: 0, totalFee: shippingFee, distanceKm: 2.5 },
                waivedShippingFee: 0,
                refundedAmount: 0
              }
            ],
            subtotal,
            shippingFee,
            grandTotal,
            status: 'Completed',
            statusHistory: [
              { status: 'Pending', changedAt: now },
              { status: 'Completed', changedAt: now, reason: 'Hoàn tất giao hàng & thu COD' }
            ],
            deliveryAddress: customer.address || '268 Lý Thường Kiệt, Q.10, TP.HCM',
            note: 'Đơn COD mẫu đã hoàn tất dùng kiểm thử Reorder & Finance',
            payment: {
              method: 'COD',
              status: 'Paid',
              paidAt: now,
              paidAmount: grandTotal,
              codReconciliationRequired: false
            },
            inventoryHold: {
              status: 'Committed',
              items: [{ foodId: salmonFood._id, quantity: 1 }],
              committedAt: now
            },
            version: 2,
            createdAt: now,
            updatedAt: now
          }
        },
        { upsert: true }
      )

      // Ensure legacy seed docs also have valid ShippingBreakdown (totalFee, baseFee, extraFee, distanceKm)
      await orders.updateMany(
        { orderCode: { $in: ['FB-SEED-COD-PENDING', 'FB-SEED-COD-COMPLETED'] }, 'deliveries.0.shipping.totalFee': { $exists: false } },
        {
          $set: {
            'deliveries.0.shipping': { baseFee: 15000, extraFee: 0, totalFee: 15000, distanceKm: 2.5 }
          }
        }
      )

      const persistedCompleted = await orders.findOne({ orderCode: 'FB-SEED-COD-COMPLETED' })
      if (persistedCompleted?._id) {
        await transactions.updateOne(
          { idempotencyKey: 'seed:cod:FB-SEED-COD-COMPLETED' },
          {
            $setOnInsert: {
              kind: 'Payment',
              status: 'Succeeded',
              amount: grandTotal,
              currency: 'VND',
              foodAmount: subtotal,
              shippingAmount: shippingFee,
              orderId: persistedCompleted._id,
              deliveryId: persistedCompleted.deliveries?.[0]?._id,
              userId: customer._id,
              method: 'COD',
              idempotencyKey: 'seed:cod:FB-SEED-COD-COMPLETED',
              source: 'CODCollection',
              verifiedAt: now,
              occurredAt: now,
              description: 'Thu tiền mặt COD đơn mẫu FB-SEED-COD-COMPLETED',
              createdAt: now,
              updatedAt: now
            }
          },
          { upsert: true }
        )
      }
      console.log(
        `✅ Verified sample COD orders (completed upserted=${completedResult.upsertedCount})`
      )

      // 4. Seed initial weight logs for customer only if customer has zero logged weights
      const weightCount = await dailyLogs.countDocuments({
        userId: customer._id,
        weightKg: { $type: 'number' }
      })
      if (weightCount === 0) {
        const d7 = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
          new Date(now.getTime() - 7 * 86400000)
        )
        const d2 = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(
          new Date(now.getTime() - 2 * 86400000)
        )
        for (const [date, weightKg, weightNote] of [
          [d7, 72.5, 'Khởi điểm tuần đầu'],
          [d2, 71.8, 'Sau tập luyện tuần 1']
        ] as const) {
          await dailyLogs.updateOne(
            { userId: customer._id, date },
            {
              $setOnInsert: {
                userId: customer._id,
                date,
                weightKg,
                weightNote,
                meals: [],
                profileChanges: [],
                createdAt: now,
                updatedAt: now
              }
            },
            { upsert: true }
          )
        }
        console.log('✅ Seeded 2 initial weight log points for test customer')
      }
    }
    console.log('✨ seed:all completed cleanly!')
  } finally {
    await client.close()
  }
}

seedAll().catch((error) => {
  console.error('❌ seed:all failed:', error)
  process.exit(1)
})
