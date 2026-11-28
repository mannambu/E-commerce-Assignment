import { ErrorWithStatus } from '~/models/Errors'
import { DeliveryPeriod, OrderStatus } from '~/models/schemas/Order.schema'

export function summarizeDeliveries(deliveries: DeliveryPeriod[]) {
  return {
    totalDays: deliveries.length,
    deliveredDays: deliveries.filter((day) => day.status === 'Completed').length,
    cancelledDays: deliveries.filter((day) => ['Cancelled', 'Rejected'].includes(day.status)).length,
    failedDays: deliveries.filter((day) => day.status === 'Failed').length,
    pendingDays: deliveries.filter((day) => !['Completed', 'Cancelled', 'Rejected', 'Failed'].includes(day.status))
      .length
  }
}

// Only terminal days contribute to the final package outcome; Failed still needs resolution.
export function aggregateOrderStatus(deliveries: DeliveryPeriod[]): OrderStatus {
  const active = deliveries.filter((day) => !['Completed', 'Cancelled', 'Rejected'].includes(day.status))
  if (!active.length) {
    if (deliveries.some((day) => day.status === 'Completed')) return 'Completed'
    if (deliveries.some((day) => day.status === 'Rejected')) return 'Rejected'
    return 'Cancelled'
  }
  const ongoing = active.filter((day) => day.status !== 'Failed')
  if (!ongoing.length) return 'Failed'
  const sequence: OrderStatus[] = ['Pending', 'Confirmed', 'Cooking', 'Ready', 'Delivering', 'Completed']
  const positions = active.filter((day) => day.status !== 'Failed').map((day) => sequence.indexOf(day.status))
  if (positions.some((position) => position < 0)) {
    throw new ErrorWithStatus({ status: 409, message: 'Trạng thái gói hỗn hợp chưa được hỗ trợ, cần đối soát' })
  }
  return sequence[Math.min(...positions)]
}
