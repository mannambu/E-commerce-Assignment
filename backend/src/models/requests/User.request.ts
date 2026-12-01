import { JwtPayload } from 'jsonwebtoken'
import { TokenType } from '~/constants/enums'
import { AccountStatus, HealthProfile, UserAddress, UserRole } from '~/models/schemas/User.schema'

export interface TokenPayload extends JwtPayload {
  user_id: string
  token_type: TokenType
  exp: number
  iat: number
  status?: string
  role?: UserRole
  sessionId?: string
  tokenVersion?: number
}

export interface RegisterReqBody {
  email: string
  username: string
  password: string
  confirm_password: string
  phone: string
  role?: UserRole.CUSTOMER
  healthProfile?: HealthProfile
}

export interface LoginReqBody {
  identifier: string
  email?: string
  password: string
  remember_me?: boolean
}

export interface LogoutReqBody {
  refresh_token: string
}

export interface RefreshTokenReqBody {
  refresh_token: string
}

export interface ForgotPasswordReqBody {
  email: string
}

export interface ResetPasswordReqBody {
  email: string
  reset_code: string
  password: string
  confirm_password: string
}

export interface UpdateMeReqBody {
  fullName?: string
  username?: string
  phone?: string
  date_of_birth?: string
  avatar?: string | null
  healthProfile?: HealthProfile
  addresses?: UserAddress[]
  old_password?: string
  password?: string
  confirm_password?: string
}

export interface GetUsersQuery {
  search?: string
  role?: UserRole
  status?: AccountStatus
  page?: string
  limit?: string
}

export interface UpdateUserStatusReqBody {
  status: AccountStatus
  reason: string
}

export interface UpdateUserRoleReqBody {
  role: UserRole
  reason: string
}

export interface HealthProfileIntakeReqBody {
  gender: 'Male' | 'Female'
  age: number
  heightCm: number
  weightKg: number
  targetWeightKg?: number
  activityLevel: 'Sedentary' | 'Light' | 'Moderate' | 'Active' | 'Very Active'
  goal: 'LoseFat' | 'GainMuscle' | 'MaintainWeight'
  allergies?: string[]
}

export interface MealRecommendationReqBody {
  days?: 1 | 7
}

export interface SwapMealRecommendationReqBody {
  current_food_id: string
  target_calories?: number
}
