import { Filter, ObjectId } from 'mongodb'
import { escapeRegExp } from 'lodash'
import HTTP_STATUS from '~/constants/httpStatus'
import { ConfirmationRequiredError, ErrorWithStatus } from '~/models/Errors'
import Food from '~/models/schemas/Food.schema'
import { CreateFoodReqBody, ReplaceFoodReqBody, UpdateFoodReqBody } from '~/models/requests/Food.request'
import { normalizeSearchText } from '~/models/schemas/common'
import { HealthGoal, UserRole } from '~/models/schemas/User.schema'
import databaseService from './database.services'
import { checkAtwaterCalories } from '~/utils/atwater'
import { costSnapshot } from '~/utils/food-cost'

type GetFoodsQuery = {
  page?: string
  limit?: string
  search?: string
  tags?: string
  goalTags?: string
  excludeAllergens?: string
  excludeMyAllergens?: string
  minPrice?: string
  maxPrice?: string
  minCalories?: string
  maxCalories?: string
  sortBy?: string
  order?: 'asc' | 'desc'
}

// Legacy documents have no normalizedName. Match their Vietnamese names in MongoDB
// before counting/pagination, without loading the catalogue or rewriting old records.
const VIETNAMESE_LETTERS: Record<string, string> = {
  a: 'aàáảãạăằắẳẵặâầấẩẫậ',
  e: 'eèéẻẽẹêềếểễệ',
  i: 'iìíỉĩị',
  o: 'oòóỏõọôồốổỗộơờớởỡợ',
  u: 'uùúủũụưừứửữự',
  y: 'yỳýỷỹỵ',
  d: 'dđ'
}

function legacyNamePattern(normalizedSearch: string) {
  return Array.from(normalizedSearch)
    .map((character) => {
      if (character === ' ') return '\\s+'
      const letters = VIETNAMESE_LETTERS[character]
      // Accept both precomposed vowels and decomposed Unicode combining marks.
      return letters ? `[${letters}][\u0300-\u036f]*` : escapeRegExp(character)
    })
    .join('')
}

function withAvailability(food: Food, isAdmin = false) {
  const availableQuantity = Math.max(0, food.stock - (food.reservedStock ?? 0))
  const visible = { ...food }
  if (!isAdmin) delete visible.cost_price
  const status = !food.isActive ? 'hidden' : availableQuantity <= 0 ? 'oos' : 'on_sale'
  return {
    ...visible,
    status,
    availability: {
      isActive: food.isActive,
      availableQuantity,
      inStock: availableQuantity > 0,
      canAddToCart: food.isActive && availableQuantity > 0
    }
  }
}

type AllergyContext = { evaluated: boolean; rules: string[] }

const isVeganRule = (rule: string) => ['vegan', 'an chay'].includes(rule)

// Use the same literal, accent-insensitive pattern for MongoDB filtering and response warnings.
function allergenPatterns(rules: string[]) {
  return rules
    .filter((rule) => !isVeganRule(rule))
    .map((allergen) => ({
      allergen,
      pattern: new RegExp(legacyNamePattern(allergen), 'i')
    }))
}

function allergyWarning(food: Food, context: AllergyContext) {
  const matchedIngredients = new Set<string>()
  const matchedAllergens: string[] = []
  for (const { allergen, pattern } of allergenPatterns(context.rules)) {
    let matched = (food.tags ?? []).some((tag) => pattern.test(tag))
    for (const ingredient of food.ingredients ?? []) {
      if ([ingredient.name, ...(ingredient.allergyTags ?? [])].some((value) => pattern.test(value))) {
        matched = true
        matchedIngredients.add(ingredient.name)
      }
    }
    if (matched) matchedAllergens.push(allergen)
  }
  return {
    evaluated: context.evaluated,
    hasMatch: matchedAllergens.length > 0,
    matchedAllergens,
    matchedIngredients: [...matchedIngredients],
    message:
      matchedAllergens.length > 0 ? `Món có thành phần trùng dị ứng của bạn: ${matchedAllergens.join(', ')}` : null
  }
}

class FoodService {
  private async getAllergyContext(customerId?: string): Promise<AllergyContext> {
    // Identity comes from a validated Customer session, never a query/body field.
    const customer = customerId
      ? await databaseService.users.findOne(
          { _id: new ObjectId(customerId), role: UserRole.CUSTOMER },
          { projection: { 'healthProfile.allergies': 1 } }
        )
      : null
    const allergies = customer?.healthProfile?.allergies
    return {
      evaluated: Array.isArray(allergies),
      rules: [
        ...new Set(
          (allergies ?? [])
            .flatMap((rule) => rule.split(/[,/]/))
            .map(normalizeSearchText)
            .filter(Boolean)
        )
      ]
    }
  }

  async getFoods(query: GetFoodsQuery, isAdmin: boolean = false, customerId?: string) {
    const invalid = (message: string): never => {
      throw new ErrorWithStatus({ status: HTTP_STATUS.UNPROCESSABLE_ENTITY, message })
    }
    for (const key of [
      'page',
      'limit',
      'search',
      'tags',
      'goalTags',
      'excludeAllergens',
      'excludeMyAllergens',
      'minPrice',
      'maxPrice',
      'minCalories',
      'maxCalories',
      'sortBy',
      'order'
    ] as const) {
      if (query[key] !== undefined && typeof query[key] !== 'string') invalid(`${key} phải là một chuỗi duy nhất`)
    }
    const positiveInteger = (value: string | undefined, fallback: number, field: string) => {
      if (value === undefined) return fallback
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        invalid(`${field} phải là số nguyên dương`)
      }
      return Number(value)
    }
    const page = positiveInteger(query.page, 1, 'page')
    const limit = positiveInteger(query.limit, 10, 'limit')
    if (limit > 100) invalid('limit không được vượt quá 100')
    const skip = (page - 1) * limit
    if (!Number.isSafeInteger(skip)) invalid('page vượt quá phạm vi hỗ trợ')
    for (const [min, max] of [
      ['minPrice', 'maxPrice'],
      ['minCalories', 'maxCalories']
    ] as const) {
      for (const key of [min, max]) {
        const value = query[key]
        if (
          value !== undefined &&
          value !== '' &&
          (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))
        ) {
          invalid(`${key} phải là số hữu hạn không âm`)
        }
      }
      if (query[min] && query[max] && Number(query[min]) > Number(query[max]))
        invalid(`${min} không được lớn hơn ${max}`)
    }
    const csv = (value?: string) => [
      ...new Set(
        (value || '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      )
    ]
    const goals = csv(query.goalTags)
    const allowedGoals: HealthGoal[] = ['LoseFat', 'GainMuscle', 'MaintainWeight']
    if (goals.some((goal) => !allowedGoals.includes(goal as HealthGoal))) invalid('goalTags không hợp lệ')
    if (query.excludeMyAllergens !== undefined && !['true', 'false'].includes(query.excludeMyAllergens)) {
      invalid('excludeMyAllergens phải là true hoặc false')
    }
    const excludeMyAllergens = query.excludeMyAllergens !== 'false'
    // Turning off exclusion must not turn off personal warnings.
    const allergyContext = await this.getAllergyContext(isAdmin ? undefined : customerId)
    const personalRules = excludeMyAllergens ? allergyContext.rules : []
    const excludedRules = [
      ...new Set([...csv(query.excludeAllergens).map(normalizeSearchText), ...personalRules])
    ].filter(Boolean)

    // Khởi tạo object match rỗng
    const match: Filter<Food> = {}

    // Filter sellable stock before counting and pagination. Admin keeps the full catalogue.
    if (!isAdmin) {
      match.isActive = true
      match.$expr = { $gt: [{ $subtract: ['$stock', { $ifNull: ['$reservedStock', 0] }] }, 0] }
    }
    if (goals.length) match.goalTags = { $in: goals as HealthGoal[] }
    if (excludedRules.length) {
      // Keep legacy free-text ingredient matching, with literal Vietnamese-aware patterns.
      // Old profiles may store the vegan restriction in allergies.
      const vegan = excludedRules.some(isVeganRule)
      const patterns = allergenPatterns(excludedRules).map(({ pattern }) => pattern)
      if (vegan) match.$and = [{ tags: { $in: [/^vegan$/i] } }]
      if (patterns.length) {
        match.$nor = [
          { 'ingredients.allergyTags': { $in: patterns } },
          { 'ingredients.name': { $in: patterns } },
          { tags: { $in: patterns } }
        ]
      }
    }

    const search = normalizeSearchText(query.search || '')
    if (search) {
      match.$or = [
        { normalizedName: { $regex: escapeRegExp(search), $options: 'i' } },
        {
          $and: [
            { $or: [{ normalizedName: { $exists: false } }, { normalizedName: '' }] },
            { name: { $regex: legacyNamePattern(search), $options: 'i' } }
          ]
        }
      ]
    }

    // Filter theo tags: ?tags=Vegan,GlutenFree
    if (query.tags?.trim()) {
      const tagsArray = query.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)

      if (tagsArray.length > 0) {
        match.tags = { $in: tagsArray }
      }
    }

    // Filter theo khoảng giá
    if (query.minPrice || query.maxPrice) {
      match.price = {}
      if (query.minPrice !== undefined && query.minPrice !== '') {
        match.price.$gte = Number(query.minPrice)
      }
      if (query.maxPrice !== undefined && query.maxPrice !== '') {
        match.price.$lte = Number(query.maxPrice)
      }
    }

    // Filter theo khoảng calories
    if (query.minCalories || query.maxCalories) {
      match.calories = {}
      if (query.minCalories !== undefined && query.minCalories !== '') {
        match.calories.$gte = Number(query.minCalories)
      }
      if (query.maxCalories !== undefined && query.maxCalories !== '') {
        match.calories.$lte = Number(query.maxCalories)
      }
    }

    // Chỉ cho phép sort theo các field an toàn
    const allowedSortFields = ['createdAt', 'price', 'calories', 'name'] as const
    if (query.sortBy !== undefined && !allowedSortFields.includes(query.sortBy as (typeof allowedSortFields)[number])) {
      invalid('sortBy không hợp lệ')
    }
    if (query.order !== undefined && !['asc', 'desc'].includes(query.order)) invalid('order không hợp lệ')
    const sortBy = allowedSortFields.includes(query.sortBy as (typeof allowedSortFields)[number])
      ? (query.sortBy as (typeof allowedSortFields)[number])
      : 'createdAt'

    const sortOrder = query.order === 'desc' ? -1 : 1

    const sort: Record<string, 1 | -1> = {
      [sortBy]: sortOrder,
      _id: sortOrder
    }

    const [foods, total] = await Promise.all([
      databaseService.foods.find(match).sort(sort).skip(skip).limit(limit).toArray(),
      databaseService.foods.countDocuments(match)
    ])

    return {
      foods: foods.map((food) => ({
        ...withAvailability(food, isAdmin),
        allergyWarning: allergyWarning(food, allergyContext)
      })),
      pagination: {
        page,
        limit,
        total,
        total_pages: Math.ceil(total / limit)
      },
      filters: {
        search: query.search || '',
        tags: query.tags || '',
        goalTags: goals.join(','),
        excludeAllergens: query.excludeAllergens || '',
        excludeMyAllergens,
        personalAllergyFilterApplied: personalRules.length > 0,
        minPrice: query.minPrice || '',
        maxPrice: query.maxPrice || '',
        minCalories: query.minCalories || '',
        maxCalories: query.maxCalories || '',
        sortBy,
        order: sortOrder === -1 ? 'desc' : 'asc'
      }
    }
  }

  async getFoodById(food_id: string, customerId?: string, isAdmin = false) {
    if (!ObjectId.isValid(food_id)) {
      throw new ErrorWithStatus({
        message: 'Food ID không hợp lệ',
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    const food = await databaseService.foods.findOne({
      _id: new ObjectId(food_id),
      isActive: true
    })

    if (!food) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy món ăn',
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    // An active but sold-out item remains readable by direct URL.
    const allergyContext = await this.getAllergyContext(customerId)
    return { ...withAvailability(food, isAdmin), allergyWarning: allergyWarning(food, allergyContext) }
  }

  async getFoodReferences(food_id: string) {
    if (!ObjectId.isValid(food_id)) {
      throw new ErrorWithStatus({
        message: 'ID món ăn không hợp lệ',
        status: HTTP_STATUS.BAD_REQUEST
      })
    }
    const foodObjectId = new ObjectId(food_id)
    const [referencedOrdersCount, pendingOrdersCount] = await Promise.all([
      databaseService.orders.countDocuments({ 'deliveries.items.foodId': foodObjectId }),
      databaseService.orders.countDocuments({
        'deliveries.items.foodId': foodObjectId,
        status: { $in: ['Pending', 'Confirmed', 'Cooking', 'Ready', 'Delivering'] }
      })
    ])
    return {
      referencedOrdersCount,
      pendingOrdersCount,
      hasOrders: referencedOrdersCount > 0
    }
  }

  async createFood(payload: CreateFoodReqBody, actorId?: string) {
    if (payload.cost_price != null) costSnapshot(payload.price, payload.cost_price)
    const atwater = checkAtwaterCalories(payload.calories, payload.nutrition)
    if (atwater.mismatch && !payload.confirmCalorieMismatch) {
      throw new ConfirmationRequiredError({
        message: atwater.message || 'Cảnh báo lệch calo Atwater (>10%)',
        status: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        atwaterWarning: atwater
      })
    }

    const food = new Food({
      name: payload.name.trim(),
      description: payload.description.trim(),
      images: payload.images,
      price: payload.price,
      cost_price: payload.cost_price,
      calories: payload.calories,
      nutrition: {
        protein: payload.nutrition.protein,
        carb: payload.nutrition.carb,
        fat: payload.nutrition.fat
      },
      ingredients: payload.ingredients.map((ingredient) => ({
        name: ingredient.name.trim(),
        allergyTags: ingredient.allergyTags.map((tag) => tag.trim())
      })),
      tags: payload.tags.map((tag) => tag.trim()),
      stock: payload.stock,
      isActive: payload.isActive ?? true,
      goalTags: payload.goalTags || []
    })

    const result = await databaseService.foods.insertOne(food)
    if (actorId && ObjectId.isValid(actorId)) {
      await databaseService.auditLogs.insertOne({
        actorId: new ObjectId(actorId),
        actorRole: UserRole.ADMIN,
        action: 'FoodCreated',
        entityType: 'Food',
        entityId: result.insertedId,
        after: {
          name: food.name,
          price: food.price,
          cost_price: food.cost_price ?? null,
          calories: food.calories,
          stock: food.stock,
          version: food.version
        },
        reason: payload.confirmCalorieMismatch ? 'Admin tạo món ăn (đã xác nhận lệch Atwater)' : 'Admin tạo món ăn',
        createdAt: new Date()
      })
    }

    return {
      ...food,
      _id: result.insertedId
    }
  }

  async replaceFood(food_id: string, payload: ReplaceFoodReqBody, actorId?: string) {
    if (!ObjectId.isValid(food_id)) {
      throw new ErrorWithStatus({
        message: 'ID món ăn không hợp lệ',
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    const foodObjectId = new ObjectId(food_id)
    const existing = await databaseService.foods.findOne({ _id: foodObjectId })
    if (!existing) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy món ăn',
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    if ((existing.version ?? 0) !== payload.version) {
      throw new ErrorWithStatus({
        message: 'Dữ liệu món ăn đã được cập nhật bởi quản trị viên khác. Vui lòng tải lại trước khi lưu.',
        status: HTTP_STATUS.CONFLICT
      })
    }

    if (payload.cost_price != null) costSnapshot(payload.price, payload.cost_price)
    const atwater = checkAtwaterCalories(payload.calories, payload.nutrition)
    if (atwater.mismatch && !payload.confirmCalorieMismatch) {
      throw new ConfirmationRequiredError({
        message: atwater.message || 'Cảnh báo lệch calo Atwater (>10%)',
        status: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        atwaterWarning: atwater
      })
    }

    const trimmedName = payload.name.trim()
    const update: Partial<Food> = {
      name: trimmedName,
      normalizedName: normalizeSearchText(trimmedName),
      description: payload.description.trim(),
      images: payload.images,
      price: payload.price,
      cost_price: payload.cost_price ?? null,
      calories: payload.calories,
      nutrition: {
        protein: payload.nutrition.protein,
        carb: payload.nutrition.carb,
        fat: payload.nutrition.fat
      },
      ingredients: payload.ingredients.map((ingredient) => ({
        name: ingredient.name.trim(),
        allergyTags: ingredient.allergyTags.map((tag) => tag.trim())
      })),
      tags: payload.tags.map((tag) => tag.trim()),
      goalTags: payload.goalTags || [],
      stock: payload.stock,
      isActive: payload.isActive ?? existing.isActive
    }

    const updatedFood = await databaseService.foods.findOneAndUpdate(
      {
        _id: foodObjectId,
        version: payload.version,
        $expr: { $lte: [{ $ifNull: ['$reservedStock', 0] }, payload.stock] }
      },
      {
        $set: update,
        $inc: { version: 1 },
        $currentDate: { updatedAt: true }
      },
      { returnDocument: 'after' }
    )

    if (!updatedFood) {
      const current = await databaseService.foods.findOne({ _id: foodObjectId })
      if (!current) {
        throw new ErrorWithStatus({
          message: 'Không tìm thấy món ăn',
          status: HTTP_STATUS.NOT_FOUND
        })
      }
      if ((current.version ?? 0) !== payload.version) {
        throw new ErrorWithStatus({
          message: 'Dữ liệu món ăn đã được cập nhật bởi quản trị viên khác. Vui lòng tải lại trước khi lưu.',
          status: HTTP_STATUS.CONFLICT
        })
      }
      throw new ErrorWithStatus({
        message: 'Tồn kho mới thấp hơn số phần đang được giữ cho đơn hàng',
        status: HTTP_STATUS.CONFLICT
      })
    }

    if (actorId && ObjectId.isValid(actorId)) {
      await databaseService.auditLogs.insertOne({
        actorId: new ObjectId(actorId),
        actorRole: UserRole.ADMIN,
        action: 'FoodUpdated',
        entityType: 'Food',
        entityId: updatedFood._id!,
        before: {
          name: existing.name,
          price: existing.price,
          cost_price: existing.cost_price ?? null,
          calories: existing.calories,
          stock: existing.stock,
          isActive: existing.isActive,
          version: existing.version
        },
        after: {
          name: updatedFood.name,
          price: updatedFood.price,
          cost_price: updatedFood.cost_price ?? null,
          calories: updatedFood.calories,
          stock: updatedFood.stock,
          isActive: updatedFood.isActive,
          version: updatedFood.version
        },
        reason: payload.confirmCalorieMismatch
          ? 'Admin cập nhật món ăn (đã xác nhận lệch Atwater)'
          : 'Admin cập nhật món ăn',
        createdAt: new Date()
      })
    }

    return updatedFood
  }

  async updateFood(food_id: string, payload: UpdateFoodReqBody, actorId?: string, headerVersion?: number) {
    if (!ObjectId.isValid(food_id)) {
      throw new ErrorWithStatus({
        message: 'ID món ăn không hợp lệ',
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    const foodObjectId = new ObjectId(food_id)
    const existing = await databaseService.foods.findOne({ _id: foodObjectId })
    if (!existing) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy món ăn',
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    const expectedVersion = payload.expectedVersion ?? headerVersion
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion! < 0)
      throw new ErrorWithStatus({ status: 428, message: 'Cần expectedVersion hoặc If-Match từ lần đọc món gần nhất' })
    if (
      payload.expectedVersion !== undefined &&
      headerVersion !== undefined &&
      payload.expectedVersion !== headerVersion
    )
      throw new ErrorWithStatus({ status: 400, message: 'expectedVersion và If-Match không khớp' })
    if ((existing.version ?? 0) !== expectedVersion) {
      throw new ErrorWithStatus({
        message: 'Dữ liệu món ăn đã được cập nhật bởi quản trị viên khác. Vui lòng tải lại trước khi lưu.',
        status: HTTP_STATUS.CONFLICT
      })
    }

    if (payload.calories !== undefined || payload.nutrition !== undefined) {
      const targetCalories = payload.calories ?? existing.calories
      const targetNutrition = payload.nutrition ?? existing.nutrition
      const atwater = checkAtwaterCalories(targetCalories, targetNutrition)
      if (atwater.mismatch && !payload.confirmCalorieMismatch) {
        throw new ConfirmationRequiredError({
          message: atwater.message || 'Cảnh báo lệch calo Atwater (>10%)',
          status: HTTP_STATUS.UNPROCESSABLE_ENTITY,
          atwaterWarning: atwater
        })
      }
    }

    const update: Partial<Food> = {}
    if (payload.cost_price != null) costSnapshot(0, payload.cost_price)
    if (payload.name !== undefined) {
      update.name = payload.name.trim()
      update.normalizedName = normalizeSearchText(update.name)
    }
    for (const key of [
      'description',
      'images',
      'price',
      'cost_price',
      'calories',
      'nutrition',
      'ingredients',
      'tags',
      'goalTags',
      'stock',
      'isActive'
    ] as const) {
      if (payload[key] !== undefined) Object.assign(update, { [key]: payload[key] })
    }
    const updatedFood = await databaseService.foods.findOneAndUpdate(
      {
        _id: foodObjectId,
        ...(existing.version === undefined ? { version: { $exists: false } } : { version: expectedVersion }),
        // Admin không được hạ tồn kho xuống dưới số phần đang giữ cho checkout.
        ...(update.stock !== undefined ? { $expr: { $lte: [{ $ifNull: ['$reservedStock', 0] }, update.stock] } } : {})
      },
      {
        $set: update,
        $inc: { version: 1 },
        $currentDate: { updatedAt: true }
      },
      { returnDocument: 'after' } // Trả về data mới sau khi update
    )

    if (!updatedFood) {
      const current = await databaseService.foods.findOne({ _id: foodObjectId })
      if (!current) {
        throw new ErrorWithStatus({
          message: 'Không tìm thấy món ăn',
          status: HTTP_STATUS.NOT_FOUND
        })
      }
      if (expectedVersion !== undefined && (current.version ?? 0) !== expectedVersion) {
        throw new ErrorWithStatus({
          message: 'Dữ liệu món ăn đã được cập nhật bởi quản trị viên khác. Vui lòng tải lại trước khi lưu.',
          status: HTTP_STATUS.CONFLICT
        })
      }
      throw new ErrorWithStatus({
        message: 'Tồn kho mới thấp hơn số phần đang được giữ cho đơn hàng',
        status: HTTP_STATUS.CONFLICT
      })
    }

    if (actorId && ObjectId.isValid(actorId)) {
      await databaseService.auditLogs.insertOne({
        actorId: new ObjectId(actorId),
        actorRole: UserRole.ADMIN,
        action: 'FoodUpdated',
        entityType: 'Food',
        entityId: updatedFood._id!,
        before: {
          name: existing.name,
          price: existing.price,
          cost_price: existing.cost_price ?? null,
          stock: existing.stock,
          isActive: existing.isActive,
          version: existing.version
        },
        after: {
          name: updatedFood.name,
          price: updatedFood.price,
          cost_price: updatedFood.cost_price ?? null,
          stock: updatedFood.stock,
          isActive: updatedFood.isActive,
          version: updatedFood.version
        },
        reason: payload.confirmCalorieMismatch
          ? 'Admin cập nhật món ăn (đã xác nhận lệch Atwater)'
          : 'Admin cập nhật món ăn',
        createdAt: new Date()
      })
    }

    return updatedFood
  }

  async deleteFood(food_id: string, actorId?: string) {
    if (!ObjectId.isValid(food_id)) {
      throw new ErrorWithStatus({
        message: 'ID món ăn không hợp lệ',
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    const foodObjectId = new ObjectId(food_id)
    const referencedOrdersCount = await databaseService.orders.countDocuments({
      'deliveries.items.foodId': foodObjectId
    })

    const deletedFood = await databaseService.foods.findOneAndUpdate(
      { _id: foodObjectId },
      {
        $set: { isActive: false },
        $inc: { version: 1 },
        $currentDate: { updatedAt: true }
      },
      { returnDocument: 'after' }
    )

    if (!deletedFood) {
      throw new ErrorWithStatus({
        message: 'Không tìm thấy món ăn',
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    if (actorId && ObjectId.isValid(actorId)) {
      await databaseService.auditLogs.insertOne({
        actorId: new ObjectId(actorId),
        actorRole: UserRole.ADMIN,
        action: 'FoodHidden',
        entityType: 'Food',
        entityId: deletedFood._id!,
        after: { isActive: false, referencedOrdersCount },
        reason:
          referencedOrdersCount > 0
            ? `Admin ẩn món ăn (đang nằm trong ${referencedOrdersCount} đơn hàng)`
            : 'Admin ẩn món ăn',
        createdAt: new Date()
      })
    }

    return {
      message:
        referencedOrdersCount > 0
          ? `Đã chuyển món ăn sang trạng thái ẩn (giữ nguyên dữ liệu cho ${referencedOrdersCount} đơn hàng liên quan)`
          : 'Xóa (ẩn) món ăn thành công',
      referencedOrdersCount,
      softHidden: true
    }
  }
}

const foodService = new FoodService()
export default foodService
