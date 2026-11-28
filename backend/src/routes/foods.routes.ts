import { Router } from 'express'
import {
  createFoodController,
  deleteFoodController,
  getFoodDetailController,
  getFoodReferencesController,
  getFoodsController,
  replaceFoodController,
  updateFoodController
} from '~/controllers/foods.controllers'
import {
  createFoodValidator,
  getFoodDetailValidator,
  replaceFoodValidator,
  updateFoodValidator
} from '~/middlewares/foods.middlewares'
import { accessTokenValidator, isAdminValidator, optionalAccessTokenValidator } from '~/middlewares/users.middlewares'
import { wrapRequestHandler } from '~/utils/handlers'

const foodsRouter = Router()

/**
 * Description. Get foods list with optional filtering, sorting and pagination
 * Path: /
 * Method: GET
 */
foodsRouter.get('/', optionalAccessTokenValidator, wrapRequestHandler(getFoodsController))

foodsRouter.get(
  '/:food_id/references',
  accessTokenValidator,
  isAdminValidator,
  getFoodDetailValidator,
  wrapRequestHandler(getFoodReferencesController)
)

/**
 * Description. Get detail of one food by id
 * Path: /:food_id
 * Method: GET
 * Params: { food_id: string }
 */
foodsRouter.get(
  '/:food_id',
  getFoodDetailValidator,
  optionalAccessTokenValidator,
  wrapRequestHandler(getFoodDetailController)
)

/**
 * Description. Create a new food item (CHỈ ADMIN MỚI ĐƯỢC TẠO)
 * Path: /
 * Method: POST
 * Header: { Authorization: Bearer <access_token> }
 */
foodsRouter.post(
  '/',
  accessTokenValidator,
  isAdminValidator, // Đặt trạm kiểm soát Admin ở đây
  createFoodValidator,
  wrapRequestHandler(createFoodController)
)

/**
 * Description. Replace/Update a food item with Optimistic Locking (Admin only)
 * Path: /:food_id
 * Method: PUT
 * Header: { Authorization: Bearer <access_token> }
 */
foodsRouter.put(
  '/:food_id',
  accessTokenValidator,
  isAdminValidator,
  getFoodDetailValidator,
  replaceFoodValidator,
  wrapRequestHandler(replaceFoodController)
)

/**
 * Description. Update a food item (Admin only)
 * Path: /:food_id
 * Method: PATCH
 * Header: { Authorization: Bearer <access_token> }
 */
foodsRouter.patch(
  '/:food_id',
  accessTokenValidator,
  isAdminValidator, // Chặn quyền Admin
  getFoodDetailValidator, // Check id hợp lệ
  updateFoodValidator, // Check body truyền lên
  wrapRequestHandler(updateFoodController)
)

/**
 * Description. Delete (Soft delete) a food item (Admin only)
 * Path: /:food_id
 * Method: DELETE
 * Header: { Authorization: Bearer <access_token> }
 */
foodsRouter.delete(
  '/:food_id',
  accessTokenValidator,
  isAdminValidator, // Chặn quyền Admin
  getFoodDetailValidator, // Check id hợp lệ
  wrapRequestHandler(deleteFoodController)
)

export default foodsRouter
