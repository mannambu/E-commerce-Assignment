import { MongoClient } from 'mongodb'
import { getDatabaseConfig } from '../src/utils/database-config'
import type Order from '../src/models/schemas/Order.schema'
import { summarizeDeliveries } from '../src/utils/order-status'

async function main() {
  const args = process.argv.slice(2)
  if (args.some((arg) => !['--apply', '--offline'].includes(arg))) throw new Error('Unknown argument')
  if (args.includes('--apply') && !args.includes('--offline'))
    throw new Error('Back up the database and stop writers before --apply --offline')
  const { uri, dbName } = getDatabaseConfig()
  const client = new MongoClient(uri)
  try {
    await client.connect()
    const orders = client.db(dbName).collection<Order>('orders')
    let inspected = 0,
      changed = 0
    for await (const order of orders.find({})) {
      inspected++
      const deliverySummary = summarizeDeliveries(order.deliveries)
      if (JSON.stringify(order.deliverySummary) === JSON.stringify(deliverySummary)) continue
      if (args.includes('--apply')) {
        const result = await orders.updateOne(
          { _id: order._id, version: order.version ?? { $exists: false } },
          { $set: { deliverySummary }, $inc: { version: 1 } }
        )
        if (!result.matchedCount) throw new Error('Concurrent order modification; stop writers and retry')
      }
      changed++
    }
    console.log({ mode: args.includes('--apply') ? 'Applied' : 'Preview', inspected, changed })
  } finally {
    await client.close()
  }
}
main().catch(() => {
  console.error('Summary migration failed. Verify arguments, data and database configuration before retrying.')
  process.exitCode = 1
})
