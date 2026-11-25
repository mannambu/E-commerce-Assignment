import { config } from 'dotenv'
import { ClientSession, Filter, ObjectId } from 'mongodb'
import { randomInt, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import {
  RESET_CODE_EXPIRES_MINUTES,
  RESET_CODE_RESEND_SECONDS,
  RESET_CODE_MAX_ATTEMPTS
} from '~/constants/password-reset'
import { TokenType } from '~/constants/enums'
import HTTP_STATUS from '~/constants/httpStatus'
import { USERS_MESSAGES } from '~/constants/messages'
import { ErrorWithStatus } from '~/models/Errors'
import {
  GetUsersQuery,
  LoginReqBody,
  RegisterReqBody,
  UpdateMeReqBody,
  TokenPayload,
  UpdateUserRoleReqBody
} from '~/models/requests/User.request'
import Food from '~/models/schemas/Food.schema'
import Session from '~/models/schemas/Session.schema'
import User, {
  AccountStatus,
  ActivityLevel,
  HealthGoal,
  HealthProfile,
  UserRole,
  ALL_ROLES,
  INTERNAL_ROLES
} from '~/models/schemas/User.schema'
import databaseService from '~/services/database.services'
import { hashPassword, hashToken, isLegacyPassword, verifyPassword } from '~/utils/crypto'
import emailService from './email.services'
import { pendingNotificationEmail } from '~/utils/notification-email'
import { signToken, verifyToken } from '~/utils/jwt'
import trackingService from './tracking.services'
import settingsService from './settings.services'
import { calculateHealthMetrics, getCalendarWeekBoundsVN } from '~/utils/health'
import { toLocalDate } from '~/models/schemas/common'
import { SignOptions } from 'jsonwebtoken'

config()

const MAX_LOGIN_ATTEMPTS = 5
const ACCOUNT_LOCK_MINUTES = 5
const REMEMBER_ME_SECONDS = 30 * 24 * 60 * 60

const parseExpiresIn = (value: string | undefined, fallbackSeconds: number): SignOptions['expiresIn'] => {
  if (!value || value.trim() === '') return fallbackSeconds
  const normalized = value.trim()
  const asNumber = Number(normalized)
  return Number.isNaN(asNumber) ? (normalized as SignOptions['expiresIn']) : asNumber
}

type MealSlot = 'Breakfast' | 'Lunch' | 'Dinner' | 'Snack'

const MEAL_CALORIE_RATIOS: Record<MealSlot, number> = {
  Breakfast: 0.25,
  Lunch: 0.35,
  Dinner: 0.3,
  Snack: 0.1
}

class UsersService {
  private normalizeRules(rules?: string[]) {
    return Array.from(
      new Set(
        (rules || [])
          .flatMap((rule) => rule.split(/[,/]|\s+\/\s+/g))
          .map((rule) => rule.trim().toLowerCase())
          .filter(Boolean)
      )
    )
  }

  private isFoodAllowed(food: Food, restrictions: string[]) {
    if (restrictions.length === 0) return true

    const source = [
      ...food.tags,
      ...food.ingredients.map((ingredient) => ingredient.name),
      ...food.ingredients.flatMap((ingredient) => ingredient.allergyTags)
    ]
      .join(' | ')
      .toLowerCase()

    const hasVeganConstraint = restrictions.some((rule) => ['vegan', 'ăn chay', 'an chay'].includes(rule))
    if (hasVeganConstraint && !food.tags.some((tag) => tag.toLowerCase().includes('vegan'))) {
      return false
    }

    return !restrictions.some((rule) => source.includes(rule))
  }

  private buildMealPlanForDay(foods: Food[], targetCalories: number, recentUsedIds?: Set<string>) {
    const dayUsed = new Set<string>()

    const meals = (Object.keys(MEAL_CALORIE_RATIOS) as MealSlot[]).map((slot) => {
      const slotTargetCalories = Math.round(targetCalories * MEAL_CALORIE_RATIOS[slot])

      // 1. Lọc món chưa dùng trong ngày
      let candidates = foods.filter((food) => !dayUsed.has(String(food._id)))

      // 2. Nếu có recentUsedIds (qua các ngày trong tuần), ưu tiên món chưa dùng gần đây để tăng đa dạng
      if (recentUsedIds && candidates.some((f) => !recentUsedIds.has(String(f._id)))) {
        const freshCandidates = candidates.filter((f) => !recentUsedIds.has(String(f._id)))
        if (freshCandidates.length > 0) {
          candidates = freshCandidates
        }
      }

      const pool = candidates.length > 0 ? candidates : foods

      // Sắp xếp các món theo độ lệch calo so với mục tiêu bữa ăn
      const sorted = [...pool].sort(
        (a, b) => Math.abs(a.calories - slotTargetCalories) - Math.abs(b.calories - slotTargetCalories)
      )

      // Lọc các món gần mục tiêu calo nhất (trong khoảng ±20% hoặc top 4-5 món gần nhất) để tăng tối đa tính đa dạng khi làm mới
      const closeCandidates = sorted.filter(
        (f) => Math.abs(f.calories - slotTargetCalories) <= slotTargetCalories * 0.2
      )
      const topPool =
        closeCandidates.length >= 2
          ? closeCandidates.slice(0, 5)
          : sorted.slice(0, Math.min(4, sorted.length))
      const selected = topPool[Math.floor(Math.random() * topPool.length)] || sorted[0]

      if (selected?._id) {
        dayUsed.add(String(selected._id))
        if (recentUsedIds) {
          recentUsedIds.add(String(selected._id))
        }
      }

      return {
        slot,
        targetCalories: slotTargetCalories,
        food: selected
          ? {
              _id: selected._id,
              name: selected.name,
              calories: selected.calories,
              price: selected.price,
              nutrition: selected.nutrition,
              images: selected.images
            }
          : null
      }
    })

    const totalCalories = meals.reduce((sum, meal) => sum + (meal.food?.calories || 0), 0)

    return {
      meals,
      totalCalories,
      targetCalories,
      deltaCalories: totalCalories - targetCalories
    }
  }

  private async signSessionTokens(user: User, sessionId: string, rememberMe = false, exp?: number) {
    const payload = {
      user_id: user._id!.toString(),
      role: user.role,
      status: user.account_status,
      sessionId,
      tokenVersion: user.tokenVersion ?? 0
    }
    const [access_token, refresh_token] = await Promise.all([
      signToken({
        payload: { ...payload, token_type: TokenType.AccessToken },
        privateKey: process.env.JWT_SECRET_ACCESS_TOKEN as string,
        options: { expiresIn: parseExpiresIn(process.env.ACCESS_TOKEN_EXPIRES_IN, 15 * 60) }
      }),
      signToken({
        payload: { ...payload, token_type: TokenType.RefreshToken, jti: randomUUID(), ...(exp ? { exp } : {}) },
        privateKey: process.env.JWT_SECRET_REFRESH_TOKEN as string,
        options: exp
          ? {}
          : {
              expiresIn: rememberMe
                ? REMEMBER_ME_SECONDS
                : parseExpiresIn(process.env.REFRESH_TOKEN_EXPIRES_IN, 7 * 24 * 60 * 60)
            }
      })
    ])
    return { access_token, refresh_token }
  }

  private async createSession(user: User, rememberMe = false) {
    const sessionId = new ObjectId()
    const tokens = await this.signSessionTokens(user, sessionId.toString(), rememberMe)
    const { iat, exp } = await verifyToken({
      token: tokens.refresh_token,
      secretOrPublicKey: process.env.JWT_SECRET_REFRESH_TOKEN as string
    })
    await databaseService.sessions.insertOne(
      new Session({
        _id: sessionId,
        sessionId,
        user_id: user._id!,
        token: hashToken(tokens.refresh_token),
        tokenVersion: user.tokenVersion ?? 0,
        iat,
        exp
      })
    )
    return { ...tokens, role: user.role }
  }

  // Every protected request checks both the account and its login session.
  async validateSession(payload: TokenPayload, refreshToken?: string) {
    if (
      !ObjectId.isValid(payload.user_id || '') ||
      !ObjectId.isValid(payload.sessionId || '') ||
      !Number.isInteger(payload.tokenVersion) ||
      !payload.role
    ) {
      throw new ErrorWithStatus({ status: 401, message: 'Invalid or revoked session' })
    }
    const user = await databaseService.users.findOne({
      _id: new ObjectId(payload.user_id),
      account_status: AccountStatus.ACTIVE,
      role: { $in: ALL_ROLES }
    })
    if (!user || user.role !== payload.role || (user.tokenVersion ?? 0) !== payload.tokenVersion) {
      throw new ErrorWithStatus({ status: 401, message: 'Invalid or revoked session' })
    }
    const session = await databaseService.sessions.findOne({
      sessionId: new ObjectId(payload.sessionId),
      user_id: user._id,
      tokenVersion: payload.tokenVersion,
      revoked_at: null,
      exp: { $gt: new Date() },
      ...(refreshToken ? { token: hashToken(refreshToken) } : {})
    })
    if (!session) throw new ErrorWithStatus({ status: 401, message: 'Invalid or revoked session' })
    return user
  }

  async checkEmailExist(email: string) {
    const user = await databaseService.users.findOne({ email: email.toLowerCase().trim() })
    return Boolean(user)
  }

  async checkUsernameExist(username: string) {
    const user = await databaseService.users.findOne({ username: username.trim() })
    return Boolean(user)
  }

  async register(payload: RegisterReqBody) {
    const user_id = new ObjectId()
    const username = payload.username.trim()

    const user = new User({
      _id: user_id,
      email: payload.email.toLowerCase().trim(),
      username,
      password: await hashPassword(payload.password),
      phone: payload.phone,
      role: UserRole.CUSTOMER,
      account_status: AccountStatus.ACTIVE
    })
    await databaseService.users.insertOne(user)
    return this.createSession(user)
  }

  async refreshToken({ refresh_token }: { refresh_token: string }) {
    const decoded = await verifyToken({
      token: refresh_token,
      secretOrPublicKey: process.env.JWT_SECRET_REFRESH_TOKEN as string
    })
    if (decoded.token_type !== TokenType.RefreshToken)
      throw new ErrorWithStatus({ status: 401, message: 'Invalid refresh token' })
    const user = await this.validateSession(decoded, refresh_token)
    const tokens = await this.signSessionTokens(user, decoded.sessionId!, false, decoded.exp)
    // Compare-and-set: only one request can rotate the same refresh token.
    const result = await databaseService.sessions.updateOne(
      {
        sessionId: new ObjectId(decoded.sessionId),
        user_id: user._id,
        token: hashToken(refresh_token),
        revoked_at: null,
        exp: { $gt: new Date() }
      },
      { $set: { token: hashToken(tokens.refresh_token), last_used_at: new Date() } }
    )
    if (result.modifiedCount !== 1)
      throw new ErrorWithStatus({ status: 401, message: 'Refresh token already used or revoked' })
    return tokens
  }

  private async handleFailedLogin(user: User & { _id: ObjectId }) {
    // Increment in MongoDB to avoid losing simultaneous failed attempts.
    const updated = await databaseService.users.findOneAndUpdate(
      {
        _id: user._id,
        password: user.password,
        tokenVersion: user.tokenVersion ?? { $exists: false },
        account_status: user.account_status
      },
      { $inc: { loginAttempts: 1 }, $currentDate: { updated_at: true } },
      { returnDocument: 'after' }
    )
    if (updated && updated.loginAttempts >= MAX_LOGIN_ATTEMPTS) {
      await databaseService.users.updateOne(
        {
          _id: user._id,
          password: user.password,
          loginAttempts: { $gte: MAX_LOGIN_ATTEMPTS },
          tokenVersion: user.tokenVersion ?? { $exists: false }
        },
        {
          $set: {
            account_status: AccountStatus.LOCKED,
            locked_until: new Date(Date.now() + ACCOUNT_LOCK_MINUTES * 60 * 1000),
            loginAttempts: 0
          },
          $inc: { tokenVersion: 1 },
          $currentDate: { updated_at: true }
        }
      )
      throw new ErrorWithStatus({ message: USERS_MESSAGES.TOO_MANY_LOGIN_ATTEMPTS, status: HTTP_STATUS.BAD_REQUEST })
    }
    throw new ErrorWithStatus({
      message: USERS_MESSAGES.EMAIL_OR_PASSWORD_IS_INCORRECT,
      status: HTTP_STATUS.UNAUTHORIZED
    })
  }

  async login(payload: LoginReqBody) {
    const identifier = (payload.identifier || payload.email || '').trim()
    const escapedIdentifier = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const user = await databaseService.users.findOne({
      role: { $in: ALL_ROLES },
      $or: [
        { email: identifier.toLowerCase() },
        { username: identifier },
        { username: new RegExp(`^${escapedIdentifier}$`, 'i') }
      ]
    })

    if (!user) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.EMAIL_OR_PASSWORD_IS_INCORRECT,
        status: HTTP_STATUS.UNAUTHORIZED
      })
    }

    if (user.account_status === AccountStatus.LOCKED && !user.locked_until) {
      throw new ErrorWithStatus({
        message: user.lockReason
          ? `${USERS_MESSAGES.ACCOUNT_IS_LOCKED}: ${user.lockReason}`
          : USERS_MESSAGES.ACCOUNT_IS_LOCKED,
        status: HTTP_STATUS.FORBIDDEN
      })
    }

    if (user.account_status === AccountStatus.LOCKED && user.locked_until && user.locked_until > new Date()) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.ACCOUNT_IS_TEMPORARILY_LOCKED,
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    if (!(await verifyPassword(payload.password, user.password))) {
      return this.handleFailedLogin(user as User & { _id: ObjectId })
    }

    // Chỉ mở khóa tạm đã hết hạn; tài khoản bị Admin khóa đã bị chặn ở trên.
    const accountStatus = user.account_status === AccountStatus.LOCKED ? AccountStatus.ACTIVE : user.account_status
    if (accountStatus !== AccountStatus.ACTIVE) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.ACCOUNT_IS_INACTIVE,
        status: HTTP_STATUS.FORBIDDEN
      })
    }

    const password = isLegacyPassword(user.password) ? await hashPassword(payload.password) : user.password
    // Do not overwrite a reset/lock that happened while password verification was running.
    const result = await databaseService.users.updateOne(
      {
        _id: user._id,
        password: user.password,
        account_status: user.account_status,
        tokenVersion: user.tokenVersion ?? { $exists: false }
      },
      {
        $set: { account_status: accountStatus, loginAttempts: 0, password },
        $unset: { locked_until: '' },
        $currentDate: { updated_at: true }
      }
    )
    if (!result.matchedCount) throw new ErrorWithStatus({ status: 401, message: 'Account changed; please login again' })
    return this.createSession({ ...user, password, account_status: accountStatus }, payload.remember_me)
  }

  async logout(refresh_token: string) {
    // Revocation stays on the same session even when refresh rotates its token.
    const decoded = await verifyToken({
      token: refresh_token,
      secretOrPublicKey: process.env.JWT_SECRET_REFRESH_TOKEN as string
    })
    if (decoded.token_type !== TokenType.RefreshToken || !ObjectId.isValid(decoded.sessionId || '')) {
      throw new ErrorWithStatus({ status: 401, message: 'Invalid refresh token' })
    }
    await databaseService.sessions.updateOne(
      { sessionId: new ObjectId(decoded.sessionId), user_id: new ObjectId(decoded.user_id) },
      { $set: { revoked_at: new Date() } }
    )
    return { message: USERS_MESSAGES.LOGOUT_SUCCESS }
  }

  async logoutAll(user_id: string) {
    await databaseService.withTransaction(async (session) => {
      await databaseService.users.updateOne({ _id: new ObjectId(user_id) }, { $inc: { tokenVersion: 1 } }, { session })
      await databaseService.sessions.deleteMany({ user_id: new ObjectId(user_id) }, { session })
    })
    return { message: USERS_MESSAGES.LOGOUT_SUCCESS }
  }

  async forgotPasswordByEmail(email: string) {
    // Check configuration before lookup, so an unconfigured server responds identically for every email.
    emailService.getResetConfig()
    const response = { message: USERS_MESSAGES.CHECK_EMAIL_TO_RESET_PASSWORD }
    const user = await databaseService.users.findOne({
      email: email.toLowerCase().trim(),
      role: { $in: ALL_ROLES }
    })
    if (!user) return response
    if (
      user.forgot_password_requested_at &&
      user.forgot_password_requested_at.getTime() > Date.now() - RESET_CODE_RESEND_SECONDS * 1000
    )
      return response
    const code = randomInt(0, 1000000).toString().padStart(6, '0')
    // Bcrypt có salt riêng để không lưu mã 6 số trực tiếp hoặc hash dễ dò trong DB.
    const codeHash = await bcrypt.hash(code, 12)
    const now = new Date()
    const result = await databaseService.users.updateOne(
      {
        _id: user._id,
        $or: [
          { forgot_password_requested_at: { $exists: false } },
          { forgot_password_requested_at: null },
          { forgot_password_requested_at: { $lte: new Date(now.getTime() - RESET_CODE_RESEND_SECONDS * 1000) } }
        ]
      },
      {
        $set: {
          forgot_password_token: codeHash,
          forgot_password_expires_at: new Date(now.getTime() + RESET_CODE_EXPIRES_MINUTES * 60 * 1000),
          forgot_password_attempts: 0,
          forgot_password_requested_at: now
        },
        $currentDate: { updated_at: true }
      }
    )
    if (!result.modifiedCount) return response // At most one email per account per minute.
    try {
      await emailService.sendPasswordReset(user.email, code)
    } catch {
      await databaseService.users.updateOne(
        { _id: user._id, forgot_password_token: codeHash },
        {
          $set: { forgot_password_token: '' },
          $unset: { forgot_password_expires_at: '' }
        }
      )
      console.error('Password reset email failed; check SMTP configuration.')
    }
    return response
  }

  async resetPassword({ email, password, reset_code }: { email: string; password: string; reset_code: string }) {
    const invalid = () => new ErrorWithStatus({ status: 401, message: USERS_MESSAGES.RESET_CODE_IS_INVALID_OR_EXPIRED })
    if (typeof email !== 'string' || typeof reset_code !== 'string' || !/^\d{6}$/.test(reset_code)) throw invalid()
    // Tăng số lần thử trước khi kiểm tra mã; các request đồng thời cũng chỉ được thử tối đa 5 lần.
    const user = await databaseService.users.findOneAndUpdate(
      {
        email: email.toLowerCase().trim(),
        role: { $in: ALL_ROLES },
        forgot_password_expires_at: { $gt: new Date() },
        forgot_password_attempts: { $lt: RESET_CODE_MAX_ATTEMPTS }
      },
      { $inc: { forgot_password_attempts: 1 } },
      { returnDocument: 'after' }
    )
    if (!user || !(await bcrypt.compare(reset_code, user.forgot_password_token))) throw invalid()
    const passwordHash = await hashPassword(password)
    await databaseService.withTransaction(async (session) => {
      const result = await databaseService.users.updateOne(
        {
          _id: user._id,
          forgot_password_token: user.forgot_password_token,
          forgot_password_expires_at: { $gt: new Date() }
        },
        {
          $set: {
            password: passwordHash,
            forgot_password_token: '',
            forgot_password_attempts: 0,
            password_changed_at: new Date()
          },
          $unset: { forgot_password_expires_at: '' },
          $inc: { tokenVersion: 1 },
          $currentDate: { updated_at: true }
        },
        { session }
      )
      if (result.modifiedCount !== 1) throw invalid()
      await databaseService.sessions.deleteMany({ user_id: user._id }, { session })
    })
    return { message: USERS_MESSAGES.RESET_PASSWORD_SUCCESS }
  }

  async getMe(user_id: string) {
    const user = await databaseService.users.findOne(
      { _id: new ObjectId(user_id) },
      {
        projection: {
          password: 0,
          forgot_password_token: 0
        }
      }
    )
    return user
  }

  async getProfile(username: string) {
    const user = await databaseService.users.findOne(
      { username },
      {
        projection: {
          password: 0,
          forgot_password_token: 0,
          created_at: 0,
          updated_at: 0
        }
      }
    )

    if (user === null) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.USER_NOT_FOUND,
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    return user
  }

  async getAllUsers(query: GetUsersQuery = {}) {
    const page = Number(query.page || 1)
    const limit = Number(query.limit || 20)
    const filter: Filter<User> = { role: { $in: ALL_ROLES } }
    if (query.role) filter.role = query.role
    if (query.status) filter.account_status = query.status

    const search = query.search?.trim()
    if (search) {
      // Tìm chuỗi người dùng nhập, không chạy nó như một biểu thức regex.
      const keyword = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      filter.$or = [{ email: keyword }, { username: keyword }, { phone: keyword }]
    }

    const [items, total] = await Promise.all([
      databaseService.users
        .find(filter, {
          projection: { _id: 1, email: 1, username: 1, phone: 1, role: 1, account_status: 1, created_at: 1 }
        })
        .sort({ created_at: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      databaseService.users.countDocuments(filter)
    ])
    return { items, page, limit, total }
  }

  async updateMe(user_id: string, payload: UpdateMeReqBody) {
    const safePayload: {
      username?: string
      phone?: string
      date_of_birth?: Date
      avatar?: string
      addresses?: import('~/models/schemas/User.schema').UserAddress[]
      password?: string
      password_changed_at?: Date
    } = {}
    const unsetPayload: { avatar?: '' } = {}

    if (typeof payload.username === 'string') {
      safePayload.username = payload.username.trim()
    }

    if (typeof payload.phone === 'string') {
      safePayload.phone = payload.phone.trim()
    }

    if (typeof payload.date_of_birth === 'string') {
      safePayload.date_of_birth = new Date(payload.date_of_birth)
    }

    if (Array.isArray(payload.addresses)) {
      safePayload.addresses = payload.addresses.map((addr, idx) => ({
        _id: addr._id || new ObjectId().toString(),
        name: typeof addr.name === 'string' ? addr.name.trim() : '',
        phone: typeof addr.phone === 'string' ? addr.phone.trim() : '',
        address: typeof addr.address === 'string' ? addr.address.trim() : '',
        isDefault: addr.isDefault !== undefined ? Boolean(addr.isDefault) : idx === 0
      }))
    }

    if (payload.old_password && payload.password) {
      const user = await databaseService.users.findOne({ _id: new ObjectId(user_id) })
      if (!user || !(await verifyPassword(payload.old_password, user.password))) {
        throw new ErrorWithStatus({
          message: 'Mật khẩu cũ không chính xác',
          status: HTTP_STATUS.UNAUTHORIZED
        })
      }
      safePayload.password = await hashPassword(payload.password)
      safePayload.password_changed_at = new Date()
    }

    if (payload.avatar === null || payload.avatar === '') {
      unsetPayload.avatar = ''
    } else if (typeof payload.avatar === 'string') {
      const normalizedAvatar = payload.avatar.trim()
      if (normalizedAvatar.length > 0) {
        safePayload.avatar = normalizedAvatar
      }
    }

    const updateDoc: {
      $set: typeof safePayload
      $currentDate: { updated_at: true }
      $unset?: typeof unsetPayload
    } = {
      $set: {
        ...safePayload
      },
      $currentDate: {
        updated_at: true
      }
    }

    if (Object.keys(unsetPayload).length > 0) {
      updateDoc.$unset = unsetPayload
    }

    const updatedUser = await databaseService.users.findOneAndUpdate(
      {
        _id: new ObjectId(user_id)
      },
      updateDoc,
      {
        returnDocument: 'after',
        projection: {
          password: 0,
          forgot_password_token: 0
        }
      }
    )

    return updatedUser
  }

  async createUser(actorId: string, payload: Omit<RegisterReqBody, 'role'> & { role: UserRole }) {
    const actor = await databaseService.users.findOne({
      _id: new ObjectId(actorId),
      role: UserRole.ADMIN,
      account_status: AccountStatus.ACTIVE
    })
    if (!actor || !(INTERNAL_ROLES as UserRole[]).includes(payload.role)) {
      throw new ErrorWithStatus({ status: 403, message: USERS_MESSAGES.NOT_AUTHORIZED })
    }
    const user = new User({
      _id: new ObjectId(),
      email: payload.email.trim().toLowerCase(),
      username: payload.username.trim(),
      password: await hashPassword(payload.password),
      phone: payload.phone,
      role: payload.role
    })
    if (await databaseService.users.findOne({ $or: [{ email: user.email }, { username: user.username }] })) {
      throw new ErrorWithStatus({ status: 409, message: 'Email or username already exists' })
    }
    await databaseService.withTransaction(async (session) => {
      const currentActor = await databaseService.users.findOne(
        { _id: actor._id, role: UserRole.ADMIN, account_status: AccountStatus.ACTIVE },
        { session }
      )
      if (!currentActor) throw new ErrorWithStatus({ status: 403, message: USERS_MESSAGES.NOT_AUTHORIZED })
      await databaseService.users.insertOne(user, { session })
      await databaseService.auditLogs.insertOne(
        {
          actorId: actor._id,
          actorRole: UserRole.ADMIN,
          action: 'UserCreated',
          entityType: 'User',
          entityId: user._id!,
          after: { email: user.email, role: user.role },
          reason: 'Admin created account',
          createdAt: new Date()
        },
        { session }
      )
    })
    return {
      _id: user._id,
      email: user.email,
      username: user.username,
      role: user.role,
      account_status: user.account_status
    }
  }

  private async protectLastAdmin(user: User, session: ClientSession) {
    if (user.role !== UserRole.ADMIN || user.account_status !== AccountStatus.ACTIVE) return
    const admins = await databaseService.users
      .find({ role: UserRole.ADMIN, account_status: AccountStatus.ACTIVE }, { session })
      .sort({ _id: 1 })
      .toArray()
    if (admins.length <= 1) {
      throw new ErrorWithStatus({ status: 409, message: 'Không thể khóa hoặc hạ quyền Admin hoạt động cuối cùng' })
    }
    // Both concurrent removals write the same guard. MongoDB retries the loser,
    // which then reads the new number of active Admins instead of removing both.
    await databaseService.users.updateOne({ _id: admins[0]._id }, { $inc: { adminGuardVersion: 1 } }, { session })
  }

  async updateUserStatus(targetUserId: string, status: AccountStatus, actorId: string, reason: string) {
    if (!ObjectId.isValid(targetUserId) || ![AccountStatus.ACTIVE, AccountStatus.LOCKED].includes(status)) {
      throw new ErrorWithStatus({ status: 400, message: 'Invalid user or status' })
    }
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
      throw new ErrorWithStatus({ status: 400, message: 'Lý do phải có từ 1 đến 500 ký tự' })
    }
    const userId = new ObjectId(targetUserId)
    const changed = await databaseService.withTransaction(async (session) => {
      const actor = await databaseService.users.findOne(
        { _id: new ObjectId(actorId), role: UserRole.ADMIN, account_status: AccountStatus.ACTIVE },
        { session }
      )
      if (!actor) throw new ErrorWithStatus({ status: 403, message: USERS_MESSAGES.NOT_AUTHORIZED })
      const user = await databaseService.users.findOne({ _id: userId }, { session })
      if (!user) throw new ErrorWithStatus({ status: 404, message: USERS_MESSAGES.USER_NOT_FOUND })

      // Khóa tạm do đăng nhập sai vẫn phải chuyển thành khóa lâu dài khi Admin yêu cầu.
      const isTemporaryLock = status === AccountStatus.LOCKED && user.locked_until != null
      if (user.account_status === status && !isTemporaryLock) return false
      if (status === AccountStatus.LOCKED) await this.protectLastAdmin(user, session)
      await databaseService.users.updateOne(
        { _id: userId },
        {
          $set: {
            account_status: status,
            lockReason: status === AccountStatus.LOCKED ? reason.trim() : '',
            loginAttempts: 0,
            forgot_password_token: ''
          },
          $unset: { locked_until: '', forgot_password_expires_at: '' },
          $inc: { tokenVersion: 1 },
          $currentDate: { updated_at: true }
        },
        { session }
      )
      await databaseService.sessions.deleteMany({ user_id: userId }, { session })
      await databaseService.auditLogs.insertOne(
        {
          actorId: actor._id,
          actorRole: UserRole.ADMIN,
          action: status === AccountStatus.LOCKED ? 'AccountLocked' : 'AccountUnlocked',
          entityType: 'User',
          entityId: userId,
          before: { account_status: user.account_status, locked_until: user.locked_until ?? null },
          after: { account_status: status, locked_until: null },
          reason: reason.trim(),
          createdAt: new Date()
        },
        { session }
      )
      const notifiedAt = new Date()
      await databaseService.notifications.insertOne(
        {
          userId,
          type: 'Account',
          priority: 'Urgent',
          entityType: 'User',
          entityId: userId,
          eventKey: `account-status:${userId}:${(user.tokenVersion || 0) + 1}`,
          title: status === AccountStatus.LOCKED ? 'Tài khoản đã bị khóa' : 'Tài khoản đã được mở khóa',
          message: `Tài khoản của bạn đã được Admin ${status === AccountStatus.LOCKED ? 'khóa' : 'mở khóa'}. Lý do: ${reason.trim()}`,
          email: pendingNotificationEmail(notifiedAt),
          createdAt: notifiedAt
        },
        { session }
      )
      return true
    })
    return { message: changed ? 'Đã cập nhật trạng thái tài khoản' : 'Trạng thái tài khoản không thay đổi', changed }
  }

  async updateUserRole(targetUserId: string, payload: UpdateUserRoleReqBody, actorId: string) {
    if (!ObjectId.isValid(targetUserId) || !ALL_ROLES.includes(payload.role)) {
      throw new ErrorWithStatus({ status: 400, message: 'Tài khoản hoặc vai trò không hợp lệ' })
    }
    if (typeof payload.reason !== 'string' || !payload.reason.trim() || payload.reason.trim().length > 500) {
      throw new ErrorWithStatus({ status: 400, message: 'Lý do phải có từ 1 đến 500 ký tự' })
    }
    const userId = new ObjectId(targetUserId)
    const changed = await databaseService.withTransaction(async (session) => {
      const actor = await databaseService.users.findOne(
        { _id: new ObjectId(actorId), role: UserRole.ADMIN, account_status: AccountStatus.ACTIVE },
        { session }
      )
      if (!actor) throw new ErrorWithStatus({ status: 403, message: USERS_MESSAGES.NOT_AUTHORIZED })
      const user = await databaseService.users.findOne({ _id: userId }, { session })
      if (!user) throw new ErrorWithStatus({ status: 404, message: USERS_MESSAGES.USER_NOT_FOUND })
      if (user.role === payload.role) return false
      if (payload.role !== UserRole.ADMIN) await this.protectLastAdmin(user, session)

      await databaseService.users.updateOne(
        { _id: userId },
        { $set: { role: payload.role }, $inc: { tokenVersion: 1 }, $currentDate: { updated_at: true } },
        { session }
      )
      await databaseService.sessions.deleteMany({ user_id: userId }, { session })
      await databaseService.auditLogs.insertOne(
        {
          actorId: actor._id,
          actorRole: UserRole.ADMIN,
          action: 'RoleChanged',
          entityType: 'User',
          entityId: userId,
          before: { role: user.role },
          after: { role: payload.role },
          reason: payload.reason.trim(),
          createdAt: new Date()
        },
        { session }
      )
      return true
    })
    return { message: changed ? 'Đã cập nhật vai trò tài khoản' : 'Vai trò tài khoản không thay đổi', changed }
  }

  async changePassword(user_id: string, new_password: string) {
    const password = await hashPassword(new_password)
    await databaseService.withTransaction(async (session) => {
      await databaseService.users.updateOne(
        { _id: new ObjectId(user_id) },
        {
          $set: { password, forgot_password_token: '', password_changed_at: new Date() },
          $unset: { forgot_password_expires_at: '' },
          $inc: { tokenVersion: 1 },
          $currentDate: { updated_at: true }
        },
        { session }
      )
      await databaseService.sessions.deleteMany({ user_id: new ObjectId(user_id) }, { session })
    })
    return { message: USERS_MESSAGES.RESET_PASSWORD_SUCCESS }
  }

  async upsertHealthProfile(
    user_id: string,
    payload: {
      gender: 'Male' | 'Female'
      age: number
      heightCm: number
      weightKg: number
      targetWeightKg?: number
      activityLevel: ActivityLevel
      goal: HealthGoal
      allergies?: string[]
    }
  ) {
    const allergies = this.normalizeRules(payload.allergies)
    const existing = await databaseService.users.findOne(
      { _id: new ObjectId(user_id) },
      { projection: { healthProfile: 1 } }
    )
    const healthConfig = await settingsService.getHealthConfig()
    const week = getCalendarWeekBoundsVN()
    const existingProfile = existing?.healthProfile
    const hasGoalChange = Boolean(existingProfile && existingProfile.goal !== payload.goal)

    let activeWeeklyOrder = false
    if (hasGoalChange) {
      const found = await databaseService.orders.findOne(
        {
          userId: new ObjectId(user_id),
          packageType: 'WEEKLY_7D',
          status: { $nin: ['Cancelled', 'Rejected', 'Completed'] },
          'deliveries.date': { $gte: week.weekStart, $lte: week.weekEnd }
        },
        { projection: { _id: 1 } }
      )
      activeWeeklyOrder = Boolean(found)
    }

    const shouldScheduleNextWeek = hasGoalChange && (week.dayOfWeek > 1 || activeWeeklyOrder)

    const effectiveGoal = shouldScheduleNextWeek ? existingProfile!.goal : payload.goal
    const metrics = calculateHealthMetrics({ ...payload, goal: effectiveGoal }, healthConfig)

    let pendingGoalChange = existingProfile?.pendingGoalChange
    if (shouldScheduleNextWeek) {
      const pendingMetrics = calculateHealthMetrics(payload, healthConfig)
      pendingGoalChange = {
        goal: payload.goal,
        effectiveFromDate: week.nextWeekStart,
        effectiveEndDate: week.nextWeekEnd,
        requestedAt: new Date(),
        targetCalories: pendingMetrics.targetCalories,
        exactTargetCalories: pendingMetrics.exactMetrics.targetCalories,
        targetAdjustedToBmr: pendingMetrics.targetAdjustedToBmr,
        macroDistribution: pendingMetrics.macroDistribution
      }
    } else if (existingProfile && existingProfile.goal === payload.goal) {
      // Keep any pending goal change only if it's still for a future week and goal wasn't reverted to it
      if (pendingGoalChange && (pendingGoalChange.goal === payload.goal || week.today >= pendingGoalChange.effectiveFromDate)) {
        pendingGoalChange = undefined
      }
    } else {
      pendingGoalChange = undefined
    }

    const targetWeightKg = payload.targetWeightKg ?? existingProfile?.targetWeightKg
    const healthProfile: HealthProfile = {
      gender: payload.gender,
      age: payload.age,
      heightCm: payload.heightCm,
      weightKg: payload.weightKg,
      ...(targetWeightKg !== undefined ? { targetWeightKg } : {}),
      activityLevel: payload.activityLevel,
      goal: effectiveGoal,
      allergies,
      ...metrics,
      ...(pendingGoalChange ? { pendingGoalChange } : {})
    }

    await trackingService.saveHealthProfile(user_id, healthProfile, existingProfile ? 'ProfileUpdate' : 'InitialSurvey')
    const updated = await databaseService.users.findOne({ _id: new ObjectId(user_id) })

    return {
      profile: updated?.healthProfile,
      metrics,
      goalChangeScheduled: shouldScheduleNextWeek,
      ...(shouldScheduleNextWeek
        ? {
            pendingGoalChange,
            effectiveFromDate: week.nextWeekStart,
            effectiveRange: { from: week.nextWeekStart, to: week.nextWeekEnd },
            scheduleNotice: `Thay đổi mục tiêu giữa tuần đã được lên lịch áp dụng từ chu kỳ tuần tới (${week.nextWeekStart} – ${week.nextWeekEnd}). Đơn hàng và thực đơn tuần hiện tại được giữ nguyên.`
          }
        : {})
    }
  }

  async getHealthMetrics(user_id: string) {
    const user = await databaseService.users.findOne(
      { _id: new ObjectId(user_id) },
      { projection: { healthProfile: 1 } }
    )

    if (!user?.healthProfile) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.HEALTH_PROFILE_NOT_FOUND,
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    let currentProfile = user.healthProfile
    const todayVN = toLocalDate(new Date())
    if (currentProfile.pendingGoalChange && todayVN >= currentProfile.pendingGoalChange.effectiveFromDate) {
      const healthConfig = await settingsService.getHealthConfig()
      const promotedGoal = currentProfile.pendingGoalChange.goal
      const metrics = calculateHealthMetrics({ ...currentProfile, goal: promotedGoal }, healthConfig)
      const { pendingGoalChange: _cleared, ...rest } = currentProfile
      currentProfile = {
        ...rest,
        goal: promotedGoal,
        ...metrics,
        version: (currentProfile.version || 0) + 1,
        calculatedAt: new Date()
      }
      await databaseService.users.updateOne(
        { _id: new ObjectId(user_id) },
        { $set: { healthProfile: currentProfile }, $currentDate: { updated_at: true } }
      )
    }

    const logs = await databaseService.dailyHealthLogs
      .find(
        { userId: new ObjectId(user_id), 'profileChanges.0': { $exists: true } },
        { projection: { profileChanges: 1 } }
      )
      .toArray()

    const history = logs
      .flatMap((log) => log.profileChanges || [])
      .sort((a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime())

    return {
      ...currentProfile,
      history
    }
  }

  async recommendMeals(user_id: string, days: 1 | 7 = 1) {
    const user = await databaseService.users.findOne(
      { _id: new ObjectId(user_id) },
      { projection: { healthProfile: 1 } }
    )

    if (!user?.healthProfile) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.HEALTH_PROFILE_REQUIRED_FOR_RECOMMENDATION,
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    const restrictions = this.normalizeRules(user.healthProfile.allergies)

    const activeFoods = await databaseService.foods
      .find({ isActive: true, stock: { $gt: 0 } })
      .project<Food>({
        _id: 1,
        name: 1,
        calories: 1,
        price: 1,
        nutrition: 1,
        images: 1,
        ingredients: 1,
        tags: 1,
        description: 1,
        stock: 1,
        isActive: 1
      })
      .toArray()

    const allowedFoods = activeFoods.filter((food) => this.isFoodAllowed(food, restrictions))
    if (allowedFoods.length === 0) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.NO_FOOD_MATCHES_RESTRICTIONS,
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    const now = new Date()
    const todayVN = toLocalDate(now)
    const [y, m, d] = todayVN.split('-').map(Number)

    // Xác định ngày bắt đầu:
    // Đơn lẻ 1 ngày (FOOD): bắt đầu từ hôm nay theo giờ Việt Nam
    // Gói tuần 7 ngày (COMBO): bếp chốt lúc 20:00 ngày hôm trước, nên nếu trước 20:00 VN thì bắt đầu từ ngày mai, nếu sau 20:00 VN thì ngày kia
    const vnHour = (now.getUTCHours() + 7) % 24
    const startOffset = days === 1 ? 0 : vnHour < 20 ? 1 : 2
    const firstPlanDate = toLocalDate(new Date(Date.UTC(y, m - 1, d + startOffset, 12, 0, 0)))

    const pendingGoal = user.healthProfile.pendingGoalChange
    const usePendingGoal = Boolean(pendingGoal && firstPlanDate >= pendingGoal.effectiveFromDate)

    const targetCalories = usePendingGoal
      ? pendingGoal!.targetCalories
      : user.healthProfile.targetCalories || calculateHealthMetrics(user.healthProfile).targetCalories

    const weeklyUsed = new Set<string>()

    const plans = Array.from({ length: days }).map((_, index) => {
      const curDate = new Date(Date.UTC(y, m - 1, d + startOffset + index, 12, 0, 0))
      const dateStr = toLocalDate(curDate)

      if (weeklyUsed.size >= Math.max(1, allowedFoods.length - 2)) {
        weeklyUsed.clear()
      }

      return {
        day: index + 1,
        date: dateStr,
        ...this.buildMealPlanForDay(allowedFoods, targetCalories, weeklyUsed)
      }
    })

    return {
      days,
      targetCalories,
      restrictions,
      plans
    }
  }

  async swapRecommendedFood(user_id: string, current_food_id: string, target_calories?: number) {
    const user = await databaseService.users.findOne(
      { _id: new ObjectId(user_id) },
      { projection: { healthProfile: 1 } }
    )

    if (!user?.healthProfile) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.HEALTH_PROFILE_REQUIRED_FOR_RECOMMENDATION,
        status: HTTP_STATUS.BAD_REQUEST
      })
    }

    const currentFood = await databaseService.foods.findOne({ _id: new ObjectId(current_food_id) })
    if (!currentFood) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.FOOD_ID_IS_INVALID,
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    const restrictions = this.normalizeRules(user.healthProfile.allergies)
    const expectedCalories = target_calories || currentFood.calories

    const candidates = await databaseService.foods
      .find({
        _id: { $ne: new ObjectId(current_food_id) },
        isActive: true,
        stock: { $gt: 0 }
      })
      .project<Food>({
        _id: 1,
        name: 1,
        calories: 1,
        price: 1,
        nutrition: 1,
        images: 1,
        ingredients: 1,
        tags: 1,
        description: 1,
        stock: 1,
        isActive: 1
      })
      .toArray()

    const allowedCandidates = candidates.filter((food) => this.isFoodAllowed(food, restrictions))
    // Lọc theo ngưỡng calo ±15% so với calo món ban đầu/mong đợi (AC 1 & AC 3 US-11)
    const calorieBound = expectedCalories * 0.15
    const withinCalorieBounds = allowedCandidates.filter(
      (food) => Math.abs(food.calories - expectedCalories) <= calorieBound
    )

    const sortedCandidates = [...withinCalorieBounds].sort(
      (a, b) => Math.abs(a.calories - expectedCalories) - Math.abs(b.calories - expectedCalories)
    )
    const nextFood = sortedCandidates[0]

    if (!nextFood) {
      throw new ErrorWithStatus({
        message: USERS_MESSAGES.NO_SWAP_CANDIDATE_FOUND,
        status: HTTP_STATUS.NOT_FOUND
      })
    }

    return {
      swappedFrom: {
        _id: currentFood._id,
        name: currentFood.name,
        calories: currentFood.calories
      },
      swappedTo: {
        _id: nextFood._id,
        name: nextFood.name,
        calories: nextFood.calories,
        price: nextFood.price,
        nutrition: nextFood.nutrition,
        images: nextFood.images
      },
      candidates: sortedCandidates.slice(0, 5).map((f) => ({
        _id: f._id,
        name: f.name,
        calories: f.calories,
        price: f.price,
        nutrition: f.nutrition,
        images: f.images
      })),
      targetCalories: expectedCalories,
      calorieDelta: nextFood.calories - expectedCalories
    }
  }
}

const usersService = new UsersService()
export default usersService
