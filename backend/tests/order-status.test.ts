import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeliveryPeriod, OrderStatus } from '../src/models/schemas/Order.schema'
import { aggregateOrderStatus, summarizeDeliveries } from '../src/utils/order-status'

const days = (...statuses: OrderStatus[]) => statuses.map((status) => ({ status }) as DeliveryPeriod)

test('weekly completion waits for every delivery to finish, and rejection counts as cancellation', () => {
  const deliveries = days('Completed', 'Cancelled', 'Rejected', 'Cancelled', 'Completed', 'Rejected', 'Completed')
  assert.equal(aggregateOrderStatus(deliveries), 'Completed')
  assert.deepEqual(summarizeDeliveries(deliveries), {
    totalDays: 7,
    deliveredDays: 3,
    cancelledDays: 4,
    failedDays: 0,
    pendingDays: 0
  })
  for (const status of ['Pending', 'Confirmed', 'Cooking', 'Ready', 'Delivering', 'Failed'] as OrderStatus[]) {
    deliveries[6].status = status
    assert.equal(aggregateOrderStatus(deliveries), status)
  }
})

test('mixed cancelled and rejected final package is Rejected; all cancelled remains Cancelled', () => {
  assert.equal(aggregateOrderStatus(days('Cancelled', 'Rejected')), 'Rejected')
  assert.equal(aggregateOrderStatus(days('Rejected', 'Rejected')), 'Rejected')
  assert.equal(aggregateOrderStatus(days('Cancelled', 'Cancelled')), 'Cancelled')
  assert.equal(aggregateOrderStatus(days('Completed', 'Failed', 'Confirmed')), 'Confirmed')
})
