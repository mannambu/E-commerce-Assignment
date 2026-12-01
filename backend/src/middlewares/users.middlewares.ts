import { NextFunction, Request, Response } from 'express'
import { checkSchema, Schema } from 'express-validator'
import { validatePassword } from '~/utils/crypto'
import { validateUsername, USERNAME_MESSAGE } from '~/utils/username'
import { ObjectId } from 'mongodb'
import { TokenType } from '~/constants/enums'
import HTTP_STATUS from '~/constants/httpStatus'
import { USERS_MESSAGES } from '~/constants/messages'
import { ErrorWithStatus } from '~/models/Errors'
import { TokenPayload } from '~/models/requests/User.request'
import { AccountStatus, UserRole, ALL_ROLES, INTERNAL_ROLES } from '~/models/schemas/User.schema'
import databaseService from '~/services/database.services'
import usersService from '~/services/user.services'
import { verifyToken } from '~/utils/jwt'
import { validate } from '~/utils/validation'

const accountFields: Schema = {
  email: {
    notEmpty: {
      errorMessage: USERS_MESSAGES.EMAIL_IS_REQUIRED
    },
    isEmail: {
      errorMessage: USERS_MESSAGES.EMAIL_IS_INVALID
    },
    trim: true,
    custom: {
      options: async (value: string) => {
        const existed = await usersService.checkEmailExist(value)
        if (existed) {
          throw new Error(USERS_MESSAGES.EMAIL_ALREADY_EXISTS)
        }
        return true
      }
    }
  },
  username: {
    notEmpty: {
      errorMessage: USERS_MESSAGES.USERNAME_IS_REQUIRED
    },
    isString: {
      errorMessage: USERS_MESSAGES.USERNAME_MUST_BE_A_STRING
    },
    isLength: {
      options: {
        min: 3,
        max: 30
      },
      errorMessage: USERS_MESSAGES.USERNAME_LENGTH_MUST_BE_FROM_3_TO_30
    },
    trim: true,
    custom: {
      options: async (value: string) => {
        const existed = await usersService.checkUsernameExist(value)
        if (existed) {
          throw new Error(USERS_MESSAGES.USERNAME_ALREADY_EXISTS)
        }
        return true
      }
    }
  },
  password: {
    notEmpty: {
      errorMessage: USERS_MESSAGES.PASSWORD_IS_REQUIRED
    },
    isString: {
      errorMessage: USERS_MESSAGES.PASSWORD_MUST_BE_A_STRING
    },
    isLength: {
      options: {
        min: 8,
        max: 50
      },
      errorMessage: USERS_MESSAGES.PASSWORD_LENGTH_MUST_BE_FROM_8_TO_50
    },
    custom: {
      options: (value: string) => {
        validatePassword(value)
        return true
      }
    }
  },
  confirm_password: {
    notEmpty: {
      errorMessage: USERS_MESSAGES.CONFIRM_PASSWORD_IS_REQUIRED
    },
    isString: {
      errorMessage: USERS_MESSAGES.CONFIRM_PASSWORD_MUST_BE_A_STRING
    },
    custom: {
      options: (value, { req }) => {
        if (value !== req.body.password) {
          throw new Error(USERS_MESSAGES.CONFIRM_PASSWORD_MUST_BE_THE_SAME_AS_PASSWORD)
        }
        return true
      }
    }
  },
  phone: {
    notEmpty: {
      errorMessage: USERS_MESSAGES.PHONE_IS_REQUIRED
    }
    // matches: {
    //   options: /^(0[3|5|7|8|9])[0-9]{8}$/,
    //   errorMessage: 'Số điện thoại không hợp lệ (định dạng Việt Nam 10 số)'
    // }
  },
  role: {
    optional: true,
    isIn: {
      options: [[UserRole.CUSTOMER]],
      errorMessage: USERS_MESSAGES.ROLE_MUST_BE_CUSTOMER
    }
  }
}

export const registerValidator = validate(
  checkSchema(
    {
      ...accountFields,
      username: {
        custom: {
          options: async (value: unknown) => {
            let username: string
            try {
              username = validateUsername(value)
            } catch {
              throw new Error(USERNAME_MESSAGE)
            }
            if (await usersService.checkUsernameExist(username)) throw new Error(USERS_MESSAGES.USERNAME_ALREADY_EXISTS)
            return true
          }
        }
      }
    },
    ['body']
  )
)

export const createUserValidator = validate(
  checkSchema(
    {
      ...accountFields,
      role: { isIn: { options: [INTERNAL_ROLES] } }
    },
    ['body']
  )
)

export const getUsersValidator = validate(
  checkSchema(
    {
      search: { optional: true, isString: { bail: true }, trim: true, isLength: { options: { max: 100 } } },
      role: { optional: true, isIn: { options: [ALL_ROLES] } },
      status: { optional: true, isIn: { options: [[AccountStatus.ACTIVE, AccountStatus.LOCKED]] } },
      page: { optional: true, isInt: { options: { min: 1, max: 1000000 } } },
      limit: { optional: true, isInt: { options: { min: 1, max: 100 } } }
    },
    ['query']
  )
)

export const loginValidator = validate(
  checkSchema(
    {
      identifier: {
        customSanitizer: { options: (value, { req }) => value || req.body.email },
        notEmpty: {
          errorMessage: USERS_MESSAGES.IDENTIFIER_IS_REQUIRED
        },
        isString: {
          errorMessage: USERS_MESSAGES.IDENTIFIER_MUST_BE_A_STRING
        },
        trim: true
      },
      password: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.PASSWORD_IS_REQUIRED
        },
        isString: {
          errorMessage: USERS_MESSAGES.PASSWORD_MUST_BE_A_STRING
        }
      },
      remember_me: {
        optional: true,
        isBoolean: {
          errorMessage: USERS_MESSAGES.REMEMBER_ME_MUST_BE_BOOLEAN
        }
      }
    },
    ['body']
  )
)

export const forgotPasswordValidator = validate(
  checkSchema(
    {
      email: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.EMAIL_IS_REQUIRED
        },
        isEmail: {
          errorMessage: USERS_MESSAGES.EMAIL_IS_INVALID
        },
        trim: true
      }
    },
    ['body']
  )
)

export const resetPasswordValidator = validate(
  checkSchema(
    {
      email: {
        trim: true,
        notEmpty: {
          errorMessage: USERS_MESSAGES.EMAIL_IS_REQUIRED
        },
        isEmail: { errorMessage: USERS_MESSAGES.EMAIL_IS_INVALID }
      },
      reset_code: {
        custom: {
          options: (value) => typeof value === 'string' && /^\d{6}$/.test(value),
          errorMessage: USERS_MESSAGES.RESET_CODE_IS_INVALID
        }
      },
      password: {
        custom: {
          options: (value: string) => {
            validatePassword(value)
            return true
          }
        }
      },
      confirm_password: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.CONFIRM_PASSWORD_IS_REQUIRED
        },
        custom: {
          options: (value, { req }) => {
            if (value !== req.body.password) {
              throw new Error(USERS_MESSAGES.CONFIRM_PASSWORD_MUST_BE_THE_SAME_AS_PASSWORD)
            }
            return true
          }
        }
      }
    },
    ['body']
  )
)

export const refreshTokenValidator = validate(
  checkSchema(
    {
      refresh_token: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.REFRESH_TOKEN_IS_REQUIRED
        },
        isString: {
          errorMessage: USERS_MESSAGES.REFRESH_TOKEN_MUST_BE_A_STRING
        },
        custom: {
          options: async (value, { req }) => {
            let decoded_refresh_token: TokenPayload
            try {
              decoded_refresh_token = await verifyToken({
                token: value,
                secretOrPublicKey: process.env.JWT_SECRET_REFRESH_TOKEN as string
              })
            } catch {
              throw new ErrorWithStatus({
                message: USERS_MESSAGES.REFRESH_TOKEN_NOT_FOUND,
                status: HTTP_STATUS.UNAUTHORIZED
              })
            }

            if (decoded_refresh_token.token_type !== TokenType.RefreshToken) {
              throw new ErrorWithStatus({
                message: USERS_MESSAGES.INVALID_REFRESH_TOKEN_TYPE,
                status: HTTP_STATUS.UNAUTHORIZED
              })
            }
            await usersService.validateSession(decoded_refresh_token, value)
            ;(req as { decoded_refresh_token?: TokenPayload }).decoded_refresh_token = decoded_refresh_token
            return true
          }
        }
      }
    },
    ['body']
  )
)

export const accessTokenValidator = validate(
  checkSchema(
    {
      Authorization: {
        custom: {
          options: async (value, { req }) => {
            const authorization = (value || req?.headers?.authorization) as string
            if (!authorization) {
              throw new ErrorWithStatus({
                message: USERS_MESSAGES.ACCESS_TOKEN_IS_REQUIRED,
                status: HTTP_STATUS.UNAUTHORIZED
              })
            }
            const access_token = /^Bearer ([^ ]+)$/i.exec(authorization)?.[1]
            if (!access_token) {
              throw new ErrorWithStatus({
                message: USERS_MESSAGES.ACCESS_TOKEN_IS_INVALID,
                status: HTTP_STATUS.UNAUTHORIZED
              })
            }
            let decoded_authorization: TokenPayload
            try {
              decoded_authorization = await verifyToken({
                token: access_token,
                secretOrPublicKey: process.env.JWT_SECRET_ACCESS_TOKEN as string
              })
            } catch {
              throw new ErrorWithStatus({
                message: USERS_MESSAGES.ACCESS_TOKEN_IS_INVALID,
                status: HTTP_STATUS.UNAUTHORIZED
              })
            }
            if (decoded_authorization.token_type !== TokenType.AccessToken) {
              throw new ErrorWithStatus({
                message: USERS_MESSAGES.INVALID_ACCESS_TOKEN_TYPE,
                status: HTTP_STATUS.UNAUTHORIZED
              })
            }
            await usersService.validateSession(decoded_authorization)
            ;(req as { decoded_authorization?: TokenPayload }).decoded_authorization =
              decoded_authorization as TokenPayload
            return true
          }
        }
      }
    },
    ['headers']
  )
)

// API công khai vẫn dùng được khi token hết hạn/thu hồi, nhưng không nhận quyền Admin.
export const optionalAccessTokenValidator = (req: Request, res: Response, next: NextFunction) => {
  if (!req.headers.authorization) return next()
  return accessTokenValidator(req, res, (error) => {
    if (error && error.status !== HTTP_STATUS.UNAUTHORIZED) return next(error)
    if (error) delete req.decoded_authorization
    next()
  })
}

export const checkEmailExistQueryValidator = validate(
  checkSchema(
    {
      email: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.EMAIL_IS_REQUIRED
        },
        isEmail: {
          errorMessage: USERS_MESSAGES.EMAIL_IS_INVALID
        },
        trim: true
      }
    },
    ['query']
  )
)

export const checkUsernameExistQueryValidator = validate(
  checkSchema(
    {
      username: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.USERNAME_IS_REQUIRED
        },
        isString: {
          errorMessage: USERS_MESSAGES.USERNAME_MUST_BE_A_STRING
        },
        isLength: {
          options: {
            min: 3,
            max: 30
          },
          errorMessage: USERS_MESSAGES.USERNAME_LENGTH_MUST_BE_FROM_3_TO_30
        },
        trim: true
      }
    },
    ['query']
  )
)

export const healthProfileIntakeValidator = validate(
  checkSchema(
    {
      gender: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.GENDER_IS_REQUIRED
        },
        isIn: {
          options: [['Male', 'Female']],
          errorMessage: USERS_MESSAGES.GENDER_IS_INVALID
        }
      },
      age: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.AGE_IS_REQUIRED
        },
        isInt: {
          errorMessage: USERS_MESSAGES.AGE_MUST_BE_AN_INTEGER,
          options: {
            min: 10,
            max: 100
          }
        },
        toInt: true
      },
      heightCm: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.HEIGHT_IS_REQUIRED
        },
        isFloat: {
          errorMessage: USERS_MESSAGES.HEIGHT_MUST_BE_A_NUMBER,
          options: {
            min: 100,
            max: 250
          }
        },
        toFloat: true
      },
      weightKg: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.WEIGHT_IS_REQUIRED
        },
        isFloat: {
          errorMessage: USERS_MESSAGES.WEIGHT_MUST_BE_A_NUMBER,
          options: {
            min: 25,
            max: 300
          }
        },
        toFloat: true
      },
      targetWeightKg: {
        optional: true,
        isFloat: {
          errorMessage: 'Cân nặng mục tiêu phải từ 25 đến 300 kg',
          options: {
            min: 25,
            max: 300
          }
        },
        toFloat: true
      },
      activityLevel: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.ACTIVITY_LEVEL_IS_REQUIRED
        },
        isIn: {
          options: [['Sedentary', 'Light', 'Moderate', 'Active', 'Very Active']],
          errorMessage: USERS_MESSAGES.ACTIVITY_LEVEL_IS_INVALID
        }
      },
      goal: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.HEALTH_GOAL_IS_REQUIRED
        },
        isIn: {
          options: [['LoseFat', 'GainMuscle', 'MaintainWeight']],
          errorMessage: USERS_MESSAGES.HEALTH_GOAL_IS_INVALID
        },
        custom: {
          options: (value, { req }) => {
            const age = Number(req.body.age)
            if (age >= 10 && age <= 15) {
              if (value !== 'MaintainWeight') {
                throw new Error('Độ tuổi 10–15 chỉ được chọn mục tiêu Duy trì cân nặng')
              }
              if (req.body.parentalConsent !== true && req.body.parental_consent !== true) {
                throw new Error('Cần có sự xác nhận của phụ huynh/người giám hộ cho độ tuổi 10–15')
              }
            } else if (age < 16 && value === 'LoseFat') {
              throw new Error('Mục tiêu Giảm cân chỉ cho phép từ 16 tuổi trở lên')
            }
            return true
          }
        }
      },
      allergies: {
        optional: true,
        isArray: {
          errorMessage: USERS_MESSAGES.ALLERGIES_MUST_BE_AN_ARRAY
        },
        custom: {
          options: (value: unknown[]) => {
            if (!Array.isArray(value) || value.every((item) => typeof item === 'string')) {
              return true
            }
            throw new Error(USERS_MESSAGES.ALLERGIES_MUST_BE_AN_ARRAY)
          }
        }
      }
    },
    ['body']
  )
)

export const updateMeValidator = validate(
  checkSchema(
    {
      fullName: {
        optional: true,
        isString: { bail: true },
        trim: true,
        isLength: { options: { min: 1, max: 100 }, errorMessage: 'Họ và tên phải từ 1 đến 100 ký tự' }
      },
      username: {
        optional: true,
        isString: {
          errorMessage: USERS_MESSAGES.USERNAME_MUST_BE_A_STRING
        },
        isLength: {
          options: {
            min: 3,
            max: 30
          },
          errorMessage: USERS_MESSAGES.USERNAME_LENGTH_MUST_BE_FROM_3_TO_30
        },
        trim: true
      },
      phone: {
        optional: true,
        isString: {
          errorMessage: USERS_MESSAGES.PHONE_IS_INVALID
        },
        trim: true
      },
      date_of_birth: {
        optional: true,
        isISO8601: {
          errorMessage: USERS_MESSAGES.VALIDATION_ERROR
        }
      },
      avatar: {
        optional: true,
        custom: {
          options: (value) => {
            if (value === null || value === '') return true
            if (typeof value !== 'string') {
              throw new Error(USERS_MESSAGES.VALIDATION_ERROR)
            }

            const normalized = value.trim()
            if (!/^https?:\/\//i.test(normalized)) {
              throw new Error(USERS_MESSAGES.VALIDATION_ERROR)
            }
            return true
          }
        }
      },
      addresses: {
        optional: true,
        isArray: {
          errorMessage: 'Danh sách địa chỉ phải là mảng'
        }
      },
      old_password: {
        optional: true,
        isString: true
      },
      password: {
        optional: true,
        isString: true,
        isLength: {
          options: { min: 8, max: 50 },
          errorMessage: USERS_MESSAGES.PASSWORD_LENGTH_MUST_BE_FROM_8_TO_50
        }
      },
      confirm_password: {
        optional: true,
        custom: {
          options: (value, { req }) => {
            if (req.body.password && value !== req.body.password) {
              throw new Error(USERS_MESSAGES.CONFIRM_PASSWORD_MUST_BE_THE_SAME_AS_PASSWORD)
            }
            return true
          }
        }
      }
    },
    ['body']
  )
)

export const mealRecommendationValidator = validate(
  checkSchema(
    {
      days: {
        optional: true,
        custom: {
          options: (value) => {
            const parsed = Number(value)
            if (parsed !== 1 && parsed !== 7) {
              throw new Error(USERS_MESSAGES.RECOMMENDATION_DAYS_MUST_BE_1_OR_7)
            }
            return true
          }
        },
        toInt: true
      }
    },
    ['body']
  )
)

export const swapMealRecommendationValidator = validate(
  checkSchema(
    {
      current_food_id: {
        notEmpty: {
          errorMessage: USERS_MESSAGES.FOOD_ID_IS_REQUIRED
        },
        custom: {
          options: (value: string) => {
            if (!ObjectId.isValid(value)) {
              throw new Error(USERS_MESSAGES.FOOD_ID_IS_INVALID)
            }
            return true
          }
        }
      },
      target_calories: {
        optional: true,
        isFloat: {
          errorMessage: USERS_MESSAGES.TARGET_CALORIES_MUST_BE_A_NUMBER,
          options: {
            gt: 0
          }
        },
        toFloat: true
      }
    },
    ['body']
  )
)

const accountChangeFields: Schema = {
  user_id: {
    in: ['params'],
    isMongoId: { errorMessage: USERS_MESSAGES.USER_ID_MUST_BE_A_STRING }
  },
  reason: {
    in: ['body'],
    isString: { bail: true },
    trim: true,
    isLength: { options: { min: 1, max: 500 }, errorMessage: 'Lý do phải có từ 1 đến 500 ký tự' }
  }
}

export const updateUserStatusValidator = validate(
  checkSchema(
    {
      ...accountChangeFields,
      status: {
        in: ['body'],
        notEmpty: {
          errorMessage: USERS_MESSAGES.VALIDATION_ERROR
        },
        isIn: {
          options: [['Active', 'Locked']],
          errorMessage: USERS_MESSAGES.VALIDATION_ERROR
        }
      }
    },
    ['params', 'body']
  )
)

export const updateUserRoleValidator = validate(
  checkSchema(
    {
      ...accountChangeFields,
      role: {
        in: ['body'],
        isIn: {
          options: [ALL_ROLES],
          errorMessage: 'Vai trò phải là Customer, Manager, Kitchen Staff, Delivery Staff hoặc Admin'
        }
      }
    },
    ['params', 'body']
  )
)

export function requireRoles(...roles: UserRole[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await databaseService.users.findOne({
        _id: new ObjectId(req.decoded_authorization!.user_id),
        account_status: AccountStatus.ACTIVE,
        role: { $in: roles }
      })
      if (!user) throw new ErrorWithStatus({ status: 403, message: USERS_MESSAGES.NOT_AUTHORIZED })
      next()
    } catch (error) {
      next(error)
    }
  }
}

export const isAdminValidator = requireRoles(UserRole.ADMIN)
export const isCustomerValidator = requireRoles(UserRole.CUSTOMER)
export const isManagerValidator = requireRoles(UserRole.MANAGER)
