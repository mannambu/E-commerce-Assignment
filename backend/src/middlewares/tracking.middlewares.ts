import { checkSchema } from 'express-validator'
import { validate } from '~/utils/validation'

export const updateWeightValidator = validate(
  checkSchema({
    date: {
      in: ['body'],
      notEmpty: {
        errorMessage: 'Ngày là bắt buộc'
      },
      isISO8601: {
        errorMessage: 'Định dạng ngày không hợp lệ'
      }
    },
    weightKg: {
      in: ['body'],
      notEmpty: {
        errorMessage: 'Cân nặng là bắt buộc'
      },
      isFloat: {
        options: { min: 25, max: 300 },
        errorMessage: 'Cân nặng phải từ 25 đến 300 kg (25–300 kg)'
      },
      toFloat: true
    },
    note: {
      in: ['body'],
      optional: true,
      isString: {
        errorMessage: 'Ghi chú phải là chuỗi'
      },
      trim: true,
      isLength: {
        options: { max: 300 },
        errorMessage: 'Ghi chú tối đa 300 ký tự'
      }
    },
    confirmAbnormalChange: {
      in: ['body'],
      optional: true,
      isBoolean: {
        errorMessage: 'confirmAbnormalChange phải là boolean'
      },
      toBoolean: true
    }
  })
)

export const getWeightHistoryValidator = validate(
  checkSchema({
    range: {
      in: ['query'],
      optional: true,
      isIn: {
        options: [['30d', '3m', 'all']],
        errorMessage: 'range phải là 30d, 3m hoặc all'
      }
    }
  })
)

export const addCaloriesValidator = validate(
  checkSchema({
    date: {
      in: ['body'],
      notEmpty: {
        errorMessage: 'Ngày là bắt buộc'
      },
      isISO8601: {
        errorMessage: 'Định dạng ngày không hợp lệ'
      }
    },
    caloriesConsumed: {
      in: ['body'],
      notEmpty: {
        errorMessage: 'Calories tiêu thụ là bắt buộc'
      },
      isFloat: {
        options: { min: 0 },
        errorMessage: 'Calories tiêu thụ phải là số không âm'
      },
      toFloat: true
    },
    note: {
      in: ['body'],
      optional: true,
      isString: {
        errorMessage: 'Ghi chú phải là chuỗi'
      },
      trim: true
    }
  })
)
