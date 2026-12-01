import { ErrorWithStatus } from '~/models/Errors'

export const USERNAME_MESSAGE =
  'Tên đăng nhập phải gồm 3–30 chữ cái ASCII (A–Z, a–z) hoặc chữ số (0–9), không dấu, không khoảng trắng hay ký tự đặc biệt'

export function validateUsername(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]{3,30}(?![\s\S])/.test(value)) {
    throw new ErrorWithStatus({ status: 422, message: USERNAME_MESSAGE })
  }
  return value
}
