import { ObjectId } from 'mongodb'

export enum UserRole {
  CUSTOMER = 'Customer',
  MANAGER = 'Manager',
  KITCHEN = 'Kitchen Staff',
  DELIVERY = 'Delivery Staff',
  ADMIN = 'Admin'
}

export const ALL_ROLES = Object.values(UserRole)
export const INTERNAL_ROLES = ALL_ROLES.filter((role) => role !== UserRole.CUSTOMER)

export enum AccountStatus {
  ACTIVE = 'Active',
  LOCKED = 'Locked'
}

export type Gender = 'Male' | 'Female'
export type ActivityLevel = 'Sedentary' | 'Light' | 'Moderate' | 'Active' | 'Very Active'
export type HealthGoal = 'LoseFat' | 'GainMuscle' | 'MaintainWeight'

export interface MacroDistribution {
  protein: number
  carb: number
  fat: number
}

export interface ExactHealthMetrics {
  bmr: number
  tdee: number
  targetCalories: number
}

export interface PendingGoalChange {
  goal: HealthGoal
  effectiveFromDate: string
  effectiveEndDate: string
  requestedAt: Date
  targetCalories: number
  exactTargetCalories?: number
  targetAdjustedToBmr?: boolean
  macroDistribution: MacroDistribution
}

export interface HealthProfile {
  gender: Gender
  age: number
  heightCm: number
  weightKg: number
  activityLevel: ActivityLevel
  goal: HealthGoal
  allergies: string[]
  dietaryRestrictions?: string[]
  targetWeightKg?: number
  bmr?: number
  tdee?: number
  targetCalories?: number
  targetAdjustedToBmr?: boolean
  safetyWarning?: string | null
  exactMetrics?: ExactHealthMetrics
  macroDistribution?: MacroDistribution
  pendingGoalChange?: PendingGoalChange
  version?: number
  calculatedAt?: Date
}

export interface UserAddress {
  _id?: string
  name: string
  phone: string
  address: string
  isDefault: boolean
}

export interface UserType {
  fullName?: string
  _id?: ObjectId
  email: string
  username?: string
  avatar?: string
  date_of_birth?: Date
  password: string
  phone?: string
  role?: UserRole
  account_status?: AccountStatus
  lockReason?: string
  adminGuardVersion?: number
  assignmentVersion?: number
  loginAttempts?: number
  lastLoginLockAt?: Date
  loginLockMinutes?: number
  locked_until?: Date
  created_at?: Date
  updated_at?: Date
  forgot_password_token?: string // Bcrypt hash của mã reset; giữ tên field cũ để tận dụng schema.
  forgot_password_expires_at?: Date | null
  forgot_password_attempts?: number
  forgot_password_requested_at?: Date | null
  password_changed_at?: Date
  tokenVersion?: number // Increment to revoke every session after reset/lock/role changes.
  notificationPreferences?: { newsEnabled: boolean }
  healthProfile?: HealthProfile
  addresses?: UserAddress[]
}

export default class User implements UserType {
  fullName?: string
  _id?: ObjectId
  email: string
  username: string
  avatar?: string
  date_of_birth?: Date
  password: string
  phone: string
  role: UserRole
  account_status: AccountStatus
  lockReason?: string
  adminGuardVersion?: number
  assignmentVersion: number
  loginAttempts: number
  lastLoginLockAt?: Date
  loginLockMinutes?: number
  locked_until?: Date
  created_at?: Date
  updated_at?: Date
  forgot_password_token: string
  forgot_password_expires_at?: Date | null
  forgot_password_attempts: number
  forgot_password_requested_at?: Date | null
  password_changed_at?: Date
  tokenVersion: number
  notificationPreferences: { newsEnabled: boolean }
  healthProfile?: HealthProfile
  addresses?: UserAddress[]

  constructor(user: UserType) {
    this._id = user._id
    this.email = user.email
    this.username = user.username ?? ''
    this.fullName = user.fullName
    this.avatar = user.avatar
    this.date_of_birth = user.date_of_birth
    this.password = user.password
    this.phone = user.phone ?? ''
    this.role = user.role ?? UserRole.CUSTOMER
    this.account_status = user.account_status ?? AccountStatus.ACTIVE
    this.lockReason = user.lockReason
    this.adminGuardVersion = user.adminGuardVersion ?? 0
    this.assignmentVersion = user.assignmentVersion ?? 0
    this.loginAttempts = user.loginAttempts ?? 0
    this.lastLoginLockAt = user.lastLoginLockAt
    this.loginLockMinutes = user.loginLockMinutes
    this.locked_until = user.locked_until
    this.forgot_password_token = user.forgot_password_token ?? ''
    this.forgot_password_expires_at = user.forgot_password_expires_at
    this.forgot_password_attempts = user.forgot_password_attempts ?? 0
    this.forgot_password_requested_at = user.forgot_password_requested_at
    this.password_changed_at = user.password_changed_at
    this.tokenVersion = user.tokenVersion ?? 0
    this.notificationPreferences = user.notificationPreferences ?? { newsEnabled: true }
    this.healthProfile = user.healthProfile
    this.addresses = user.addresses ?? []
    const now = new Date()
    this.created_at = user.created_at || now
    this.updated_at = user.updated_at || now
  }
}
