import crypto from 'crypto'
import ExcelJS from 'exceljs'
import { ObjectId } from 'mongodb'
import { ErrorWithStatus } from '~/models/Errors'
import { AccountStatus, UserRole } from '~/models/schemas/User.schema'
import { buildCODFinance, financeError, financeRange } from '~/utils/cod-finance'
import database from './database.services'
import { readCODLedger } from './cod-ledger.services'

type ExportJobStatus = 'Pending' | 'Processing' | 'Completed' | 'Failed'
interface ExportJob {
  jobId: string
  actorId: string
  from: string
  to: string
  status: ExportJobStatus
  fileName: string
  buffer?: Buffer
  error?: string
  createdAt: Date
  completedAt?: Date
}

class FinanceService {
  private exportJobs = new Map<string, ExportJob>()

  private pruneOldJobs() {
    const cutoff = Date.now() - 30 * 60 * 1000
    for (const [id, job] of this.exportJobs.entries()) {
      if (job.createdAt.getTime() < cutoff) this.exportJobs.delete(id)
    }
    while (this.exportJobs.size > 30) {
      const oldestKey = this.exportJobs.keys().next().value
      if (!oldestKey) break
      this.exportJobs.delete(oldestKey)
    }
  }
  async report(actorId: string, from: string, to: string) {
    const range = financeRange(from, to)
    if (!ObjectId.isValid(actorId)) throw new ErrorWithStatus({ status: 403, message: 'Không có quyền xem báo cáo' })
    return database.withTransaction(async (session) => {
      const actor = await database.users.findOne(
        {
          _id: new ObjectId(actorId),
          account_status: AccountStatus.ACTIVE,
          role: { $in: [UserRole.MANAGER, UserRole.ADMIN] }
        },
        { session }
      )
      if (!actor) throw new ErrorWithStatus({ status: 403, message: 'Chỉ Manager và Admin được đọc báo cáo' })
      const activity = await database.transactions
        .find(
          {
            method: 'COD',
            status: 'Succeeded',
            kind: { $in: ['Payment', 'Refund'] },
            occurredAt: { $gte: range.start, $lt: range.end }
          },
          { session }
        )
        .limit(10001)
        .toArray()
      if (activity.length > 10000)
        throw new ErrorWithStatus({ status: 422, message: 'Kỳ báo cáo quá nhiều giao dịch; hãy thu hẹp khoảng ngày' })
      const orders = await database.orders
        .find(
          {
            'payment.method': 'COD',
            $or: [
              { _id: { $in: activity.flatMap((entry) => (entry.orderId ? [entry.orderId] : [])) } },
              { 'deliveries.date': { $gte: from, $lte: to } },
              { 'deliveries.deliveryResult.recordedAt': { $gte: range.start, $lt: range.end } },
              { 'deliveries.statusHistory.changedAt': { $gte: range.start, $lt: range.end } }
            ]
          },
          { session }
        )
        .limit(1001)
        .toArray()
      if (orders.length > 1000)
        throw new ErrorWithStatus({ status: 422, message: 'Kỳ báo cáo quá nhiều đơn; hãy thu hẹp khoảng ngày' })
      const known = new Set(orders.map((order) => String(order._id)))
      if (activity.some((entry) => !entry.orderId || !known.has(String(entry.orderId))))
        financeError('giao dịch COD không có đơn COD tương ứng')
      const transactions = []
      for (const order of orders) transactions.push(...(await readCODLedger(order, session)))
      const report = buildCODFinance(orders, transactions, range)
      const customers = await database.users
        .find({ _id: { $in: orders.map((order) => order.userId) } }, { session, projection: { username: 1, email: 1 } })
        .toArray()
      const customerMap = new Map(
        customers.map((user) => [String(user._id), { username: user.username, email: user.email }])
      )
      return { ...report, rows: report.rows.map((row) => ({ ...row, customer: customerMap.get(row.userId) || null })) }
    })
  }

  private async buildWorkbookBuffer(report: Awaited<ReturnType<FinanceService['report']>>): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'FitBite Financial Reporting'
    workbook.created = new Date()

    const summarySheet = workbook.addWorksheet('Tong quan')
    summarySheet.columns = [
      { header: 'Chỉ số tài chính (COD)', key: 'metric', width: 40 },
      { header: 'Giá trị', key: 'value', width: 24 }
    ]
    summarySheet.addRows([
      { metric: 'Kỳ báo cáo', value: `${report.period.from} → ${report.period.to} (${report.period.timezone})` },
      { metric: 'Doanh thu món (VND)', value: report.summary.foodRevenue },
      { metric: 'Doanh thu giao hàng - tách riêng (VND)', value: report.summary.shippingRevenue },
      { metric: 'Giá vốn hàng bán COGS (VND)', value: report.summary.cost },
      { metric: 'Lợi nhuận gộp món ăn (VND)', value: report.summary.grossProfit },
      { metric: 'Tiền mặt thực thu COD (VND)', value: report.summary.cashCollected },
      { metric: 'Hoàn tiền COD (VND)', value: report.summary.cashRefunded },
      { metric: 'Dòng tiền mặt ròng (VND)', value: report.summary.netCash },
      { metric: 'Số đơn hàng ghi nhận doanh thu', value: report.summary.recognizedOrderCount },
      { metric: 'Số lượt giao ghi nhận doanh thu', value: report.summary.recognizedDeliveryCount },
      { metric: 'Lượt giao có giá vốn ước tính', value: report.summary.estimatedCostDeliveryCount },
      { metric: 'Số lượt có chênh lệch COD', value: report.summary.codDiscrepancyCount },
      { metric: 'Tổng giá trị chênh lệch COD (VND)', value: report.summary.codDiscrepancyAmount }
    ])

    const dailySheet = workbook.addWorksheet('Theo ngay')
    dailySheet.columns = [
      { header: 'Ngày', key: 'date', width: 14 },
      { header: 'Doanh thu món (VND)', key: 'foodRevenue', width: 22 },
      { header: 'Phí giao hàng (VND)', key: 'shippingRevenue', width: 20 },
      { header: 'Giá vốn (VND)', key: 'cost', width: 18 },
      { header: 'Lợi nhuận gộp món (VND)', key: 'grossProfit', width: 22 },
      { header: 'Thu tiền mặt COD (VND)', key: 'cashCollected', width: 22 },
      { header: 'Hoàn tiền COD (VND)', key: 'cashRefunded', width: 20 },
      { header: 'Dòng tiền ròng (VND)', key: 'netCash', width: 20 }
    ]
    dailySheet.addRows(report.daily)

    const foodSheet = workbook.addWorksheet('Theo mon an')
    foodSheet.columns = [
      { header: 'Mã món', key: 'foodId', width: 26 },
      { header: 'Tên món ăn', key: 'name', width: 34 },
      { header: 'Số lượng bán', key: 'quantity', width: 14 },
      { header: 'Doanh thu món (VND)', key: 'revenue', width: 22 },
      { header: 'Giá vốn (VND)', key: 'cost', width: 18 },
      { header: 'Lợi nhuận gộp (VND)', key: 'grossProfit', width: 20 },
      { header: 'SL ước tính giá vốn', key: 'estimatedQuantity', width: 20 }
    ]
    foodSheet.addRows(report.byFood)

    const detailSheet = workbook.addWorksheet('Chi tiet don COD')
    detailSheet.columns = [
      { header: 'Mã đơn', key: 'orderCode', width: 22 },
      { header: 'Ngày giao', key: 'deliveryDate', width: 14 },
      { header: 'Khách hàng', key: 'customerEmail', width: 30 },
      { header: 'Trạng thái giao', key: 'currentStatus', width: 16 },
      { header: 'Phải thu (VND)', key: 'expectedAmount', width: 16 },
      { header: 'Đã thu COD (VND)', key: 'collectedAsOfEnd', width: 18 },
      { header: 'Đã hoàn (VND)', key: 'refundedAsOfEnd', width: 16 },
      { header: 'Còn phải thu/thừa (VND)', key: 'balanceAsOfEnd', width: 22 },
      { header: 'Chênh lệch ghi nhận (VND)', key: 'codDifference', width: 22 },
      { header: 'Doanh thu món (VND)', key: 'foodRevenue', width: 20 },
      { header: 'Phí giao hàng (VND)', key: 'shippingRevenue', width: 18 },
      { header: 'Giá vốn (VND)', key: 'cost', width: 16 },
      { header: 'Lợi nhuận gộp (VND)', key: 'grossProfit', width: 18 },
      { header: 'Ước tính giá vốn', key: 'estimatedCost', width: 18 },
      { header: 'Trạng thái ghi nhận', key: 'recognitionStatus', width: 22 }
    ]
    detailSheet.addRows(
      report.rows.map((row) => ({
        ...row,
        customerEmail: row.customer?.email || row.customer?.username || row.userId,
        estimatedCost: row.estimatedCost ? 'Có (ước tính 60%)' : 'Không'
      }))
    )

    const arrayBuffer = await workbook.xlsx.writeBuffer()
    return Buffer.from(arrayBuffer)
  }

  async startExport(actorId: string, from: string, to: string) {
    financeRange(from, to)
    if (!ObjectId.isValid(actorId)) throw new ErrorWithStatus({ status: 403, message: 'Không có quyền xuất báo cáo' })
    const actor = await database.users.findOne({
      _id: new ObjectId(actorId),
      account_status: AccountStatus.ACTIVE,
      role: { $in: [UserRole.MANAGER, UserRole.ADMIN] }
    })
    if (!actor) throw new ErrorWithStatus({ status: 403, message: 'Chỉ Manager và Admin được xuất báo cáo Excel' })

    this.pruneOldJobs()
    const jobId = crypto.randomUUID()
    const fileName = `fitbite-finance-cod-${from}-to-${to}.xlsx`
    const job: ExportJob = {
      jobId,
      actorId,
      from,
      to,
      status: 'Pending',
      fileName,
      createdAt: new Date()
    }
    this.exportJobs.set(jobId, job)

    setImmediate(async () => {
      job.status = 'Processing'
      try {
        const report = await this.report(actorId, from, to)
        job.buffer = await this.buildWorkbookBuffer(report)
        job.status = 'Completed'
        job.completedAt = new Date()
      } catch (error) {
        job.status = 'Failed'
        job.error = error instanceof Error ? error.message : 'Không thể tạo tệp Excel'
      }
    })

    return {
      jobId: job.jobId,
      status: job.status,
      fileName: job.fileName,
      createdAt: job.createdAt,
      statusUrl: `/workspace/finance/export/${job.jobId}`,
      downloadUrl: `/workspace/finance/export/${job.jobId}/download`
    }
  }

  getExportStatus(actorId: string, jobId: string) {
    const job = this.exportJobs.get(jobId)
    if (!job || job.actorId !== actorId) {
      throw new ErrorWithStatus({ status: 404, message: 'Không tìm thấy tác vụ xuất báo cáo' })
    }
    return {
      jobId: job.jobId,
      status: job.status,
      fileName: job.fileName,
      ready: job.status === 'Completed' && Boolean(job.buffer),
      error: job.error || null,
      createdAt: job.createdAt,
      completedAt: job.completedAt || null,
      downloadUrl: `/workspace/finance/export/${job.jobId}/download`
    }
  }

  getExportDownload(actorId: string, jobId: string) {
    const job = this.exportJobs.get(jobId)
    if (!job || job.actorId !== actorId) {
      throw new ErrorWithStatus({ status: 404, message: 'Không tìm thấy tác vụ xuất báo cáo' })
    }
    if (job.status === 'Failed') {
      throw new ErrorWithStatus({ status: 500, message: job.error || 'Tác vụ xuất Excel thất bại' })
    }
    if (job.status !== 'Completed' || !job.buffer) {
      throw new ErrorWithStatus({ status: 409, message: 'Tệp Excel đang được tạo, vui lòng thử lại sau giây lát' })
    }
    return { fileName: job.fileName, buffer: job.buffer }
  }
}
export default new FinanceService()
