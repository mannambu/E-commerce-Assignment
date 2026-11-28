import { Router } from 'express'
import { checkSchema } from 'express-validator'
import { accessTokenValidator, isCustomerValidator } from '~/middlewares/users.middlewares'
import { wrapRequestHandler } from '~/utils/handlers'
import { validate } from '~/utils/validation'
import plans from '~/services/meal-plans.services'
const router = Router()
router.use(accessTokenValidator, isCustomerValidator)
router.get(
  '/',
  validate(
    checkSchema({
      page: { in: ['query'], optional: true, isString: { bail: true }, isInt: { options: { min: 1, max: 1000000 } } },
      limit: { in: ['query'], optional: true, isString: { bail: true }, isInt: { options: { min: 1, max: 100 } } }
    })
  ),
  wrapRequestHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json({
      result: await plans.list(
        req.decoded_authorization!.user_id,
        Number(req.query.page || 1),
        Number(req.query.limit || 20)
      )
    })
  })
)
router.get(
  '/:id',
  wrapRequestHandler(async (req, res) => {
    res
      .set('Cache-Control', 'private, no-store')
      .json({ result: await plans.get(req.decoded_authorization!.user_id, String((req.params as { id: string }).id)) })
  })
)
router.post(
  '/',
  wrapRequestHandler(async (req, res) => {
    res
      .status(201)
      .set('Cache-Control', 'private, no-store')
      .json({ result: await plans.save(req.decoded_authorization!.user_id, req.body) })
  })
)
router.put(
  '/:id',
  wrapRequestHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store').json({
      result: await plans.save(req.decoded_authorization!.user_id, req.body, String((req.params as { id: string }).id))
    })
  })
)
export default router
