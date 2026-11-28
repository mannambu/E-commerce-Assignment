import { Router } from 'express'
import { checkSchema } from 'express-validator'
import { accessTokenValidator, requireRoles } from '~/middlewares/users.middlewares'
import { UserRole } from '~/models/schemas/User.schema'
import { validate } from '~/utils/validation'
import { wrapRequestHandler } from '~/utils/handlers'
import finance from '~/services/finance.services'

const router = Router()
router.use(accessTokenValidator, requireRoles(UserRole.MANAGER, UserRole.ADMIN))

const financeQueryValidator = validate(
  checkSchema({
    from: { in: ['query'], isString: { bail: true }, matches: { options: /^\d{4}-\d{2}-\d{2}$/ } },
    to: { in: ['query'], isString: { bail: true }, matches: { options: /^\d{4}-\d{2}-\d{2}$/ } },
    page: { in: ['query'], optional: true, isString: { bail: true }, isInt: { options: { min: 1, max: 1000000 } } },
    limit: { in: ['query'], optional: true, isString: { bail: true }, isInt: { options: { min: 1, max: 100 } } }
  })
)

router.get(
  '/summary',
  financeQueryValidator,
  wrapRequestHandler(async (req, res) => {
    const { rows, ...result } = await finance.report(
      req.decoded_authorization!.user_id,
      String(req.query.from),
      String(req.query.to)
    )
    res.set('Cache-Control', 'private, no-store').json({ result: { ...result, deliveryRows: rows.length } })
  })
)
router.get(
  '/deliveries',
  financeQueryValidator,
  wrapRequestHandler(async (req, res) => {
    const report = await finance.report(
      req.decoded_authorization!.user_id,
      String(req.query.from),
      String(req.query.to)
    )
    const page = Number(req.query.page || 1),
      limit = Number(req.query.limit || 20)
    res.set('Cache-Control', 'private, no-store').json({
      result: {
        period: report.period,
        items: report.rows.slice((page - 1) * limit, page * limit),
        page,
        limit,
        total: report.rows.length,
        warnings: report.warnings
      }
    })
  })
)

router.post(
  '/export',
  validate(
    checkSchema({
      from: {
        in: ['body', 'query'],
        isString: { bail: true },
        matches: { options: /^\d{4}-\d{2}-\d{2}$/ }
      },
      to: {
        in: ['body', 'query'],
        isString: { bail: true },
        matches: { options: /^\d{4}-\d{2}-\d{2}$/ }
      }
    })
  ),
  wrapRequestHandler(async (req, res) => {
    const from = String((req.body as { from?: string })?.from || req.query.from)
    const to = String((req.body as { to?: string })?.to || req.query.to)
    const result = await finance.startExport(req.decoded_authorization!.user_id, from, to)
    res.status(202).set('Cache-Control', 'private, no-store').json({
      message: 'Đang tạo tệp Excel báo cáo tài chính COD',
      result
    })
  })
)

router.get(
  '/export/:jobId',
  wrapRequestHandler(async (req, res) => {
    const { jobId } = req.params as { jobId: string }
    const result = finance.getExportStatus(req.decoded_authorization!.user_id, String(jobId))
    res.set('Cache-Control', 'private, no-store').json({ result })
  })
)

router.get(
  '/export/:jobId/download',
  wrapRequestHandler(async (req, res) => {
    const { jobId } = req.params as { jobId: string }
    const { fileName, buffer } = finance.getExportDownload(
      req.decoded_authorization!.user_id,
      String(jobId)
    )
    res.set('Cache-Control', 'private, no-store')
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Content-Disposition', `attachment; filename="${fileName}"`)
    res.send(buffer)
  })
)

export default router
