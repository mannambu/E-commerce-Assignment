import HTTP_STATUS from '~/constants/httpStatus'
import { USERS_MESSAGES } from '~/constants/messages'

type ErrorsType = Record<
  string,
  {
    msg: string
    [key: string]: any
  }
>
export class ErrorWithStatus {
  message: string
  status: number
  constructor({ message, status }: { message: string; status: number }) {
    this.message = message
    this.status = status
  }
}

export class ConfirmationRequiredError extends ErrorWithStatus {
  requiresConfirmation: boolean
  [key: string]: unknown
  constructor({ message, status = HTTP_STATUS.UNPROCESSABLE_ENTITY, ...extra }: { message: string; status?: number; [key: string]: unknown }) {
    super({ message, status })
    this.requiresConfirmation = true
    Object.assign(this, extra)
  }
}

export class EntityError extends ErrorWithStatus {
  errors: ErrorsType
  constructor({ message = USERS_MESSAGES.VALIDATION_ERROR, errors }: { message?: string; errors: ErrorsType }) {
    super({ message, status: HTTP_STATUS.UNPROCESSABLE_ENTITY })
    this.errors = errors
  }
}
