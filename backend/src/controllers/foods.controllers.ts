import { Request, Response } from 'express'
import { ParamsDictionary } from 'express-serve-static-core'
import HTTP_STATUS from '~/constants/httpStatus'
import foodService from '~/services/foods.services'
import { CreateFoodReqBody, ReplaceFoodReqBody, UpdateFoodReqBody } from '~/models/requests/Food.request'
import { UserRole } from '~/models/schemas/User.schema'

type FoodParams = {
  food_id: string
}

export const getFoodsController = async (req: Request, res: Response) => {
  // Middleware đã xác thực cả JWT, tài khoản và phiên đăng nhập.
  const isAdmin = req.decoded_authorization?.role === UserRole.ADMIN
  const customerId =
    req.decoded_authorization?.role === UserRole.CUSTOMER ? req.decoded_authorization.user_id : undefined
  const result = await foodService.getFoods(req.query, isAdmin, customerId)

  res.set('Cache-Control', 'private, no-store')
  return res.status(HTTP_STATUS.OK).json({
    message: 'Lấy danh sách món ăn thành công',
    result
  })
}

export const getFoodDetailController = async (req: Request<FoodParams>, res: Response) => {
  const customerId =
    req.decoded_authorization?.role === UserRole.CUSTOMER ? req.decoded_authorization.user_id : undefined
  const result = await foodService.getFoodById(
    req.params.food_id,
    customerId,
    req.decoded_authorization?.role === UserRole.ADMIN
  )

  res.set('Cache-Control', 'private, no-store')
  return res.status(HTTP_STATUS.OK).json({
    message: 'Lấy chi tiết món ăn thành công',
    result
  })
}

export const getFoodReferencesController = async (req: Request<FoodParams>, res: Response) => {
  const result = await foodService.getFoodReferences(req.params.food_id)
  res.set('Cache-Control', 'private, no-store')
  return res.status(HTTP_STATUS.OK).json({
    message: 'Lấy thông tin đơn hàng liên quan thành công',
    result
  })
}

export const createFoodController = async (
  req: Request<ParamsDictionary, unknown, CreateFoodReqBody>,
  res: Response
) => {
  const result = await foodService.createFood(req.body, req.decoded_authorization?.user_id)

  return res.status(HTTP_STATUS.CREATED).json({
    message: 'Tạo món ăn thành công',
    result
  })
}

export const replaceFoodController = async (
  req: Request<FoodParams, unknown, ReplaceFoodReqBody>,
  res: Response
) => {
  const { food_id } = req.params as FoodParams
  const result = await foodService.replaceFood(food_id, req.body, req.decoded_authorization?.user_id)

  return res.status(HTTP_STATUS.OK).json({
    message: 'Cập nhật món ăn thành công',
    result
  })
}

export const updateFoodController = async (req: Request<FoodParams, unknown, UpdateFoodReqBody>, res: Response) => {
  const { food_id } = req.params as FoodParams
  const ifMatch = req.headers['if-match']
  const headerVersion =
    typeof ifMatch === 'string' && /^\d+$/.test(ifMatch.replace(/"/g, '').trim())
      ? Number(ifMatch.replace(/"/g, '').trim())
      : undefined
  // req.body đã được filter sạch sẽ qua updateFoodValidator
  const result = await foodService.updateFood(food_id, req.body, req.decoded_authorization?.user_id, headerVersion)

  return res.status(HTTP_STATUS.OK).json({
    message: 'Cập nhật món ăn thành công',
    result
  })
}

export const deleteFoodController = async (req: Request, res: Response) => {
  const { food_id } = req.params as FoodParams
  const result = await foodService.deleteFood(food_id, req.decoded_authorization?.user_id)

  return res.status(HTTP_STATUS.OK).json(result)
}
