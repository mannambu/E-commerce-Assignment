import { randomUUID } from 'node:crypto'
import { RESET_CODE_EXPIRES_MINUTES } from '~/constants/password-reset'
import { ErrorWithStatus } from '~/models/Errors'
import { validRecipient } from '~/utils/notification-email'

class EmailDeliveryError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number
  ) {
    super(`Email delivery failed: ${code}`)
  }
}

class EmailService {
  getEmailConfig() {
    const apiKey = process.env.RESEND_API_KEY?.trim()
    const from = process.env.EMAIL_FROM?.trim()
    const address = from?.includes('<') ? /^([^<>]+)<([^<>]+)>$/.exec(from)?.[2] : from
    if (!apiKey || /[\s"']/.test(apiKey) || !from || /[\r\n]/.test(from) || !validRecipient(address)) {
      throw new ErrorWithStatus({ status: 503, message: 'Chưa cấu hình RESEND_API_KEY hoặc EMAIL_FROM hợp lệ' })
    }
    return { apiKey, from }
  }

  getResetConfig() {
    return this.getEmailConfig()
  }

  private async send(email: string, subject: string, text: string, key: string, kind: 'reset' | 'notification') {
    const { apiKey, from } = this.getEmailConfig()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': key
        },
        body: JSON.stringify({ from, to: [email], subject, text })
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new EmailDeliveryError('PROVIDER_REJECTED', response.status)
      }
      const result = (await response.json()) as { id?: unknown } | null
      if (!result || typeof result.id !== 'string' || !result.id.trim())
        throw new EmailDeliveryError('INVALID_RESPONSE')
      // Accepted by Resend, not a guarantee of inbox delivery. Check Resend's dashboard for bounces.
    } catch (error) {
      const safe =
        error instanceof EmailDeliveryError
          ? error
          : new EmailDeliveryError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_OR_RESPONSE_ERROR')
      // Never log the API key, recipient, OTP, body or provider's raw error message.
      console.error('[email] Resend delivery failed', { kind, code: safe.code, status: safe.status })
      throw safe
    } finally {
      clearTimeout(timer)
    }
  }

  async sendNotification(email: string, notification: { id: string; title: string; message: string }) {
    if (!validRecipient(email) || !/^[a-f\d]{24}$/i.test(notification.id))
      throw new Error('Invalid notification recipient or ID')
    await this.send(
      email,
      `Fitbite - ${notification.title.replace(/[\r\n]/g, ' ').slice(0, 200)}`,
      `${notification.message}\n\nThông báo tự động từ Fitbite. Vui lòng đăng nhập để xem trạng thái hiện tại.`,
      `notification/${notification.id}`,
      'notification'
    )
  }

  async sendPasswordReset(email: string, code: string) {
    if (!validRecipient(email) || !/^\d{6}$/.test(code)) throw new Error('Invalid password reset recipient or code')
    await this.send(
      email,
      'Fitbite - Đặt lại mật khẩu',
      [
        `Mã xác nhận đặt lại mật khẩu: ${code}`,
        `Mã có hiệu lực ${RESET_CODE_EXPIRES_MINUTES} phút.`,
        'Mã chỉ được sử dụng một lần.',
        'Không chia sẻ mã này với bất kỳ ai.',
        'Nếu bạn không yêu cầu, hãy bỏ qua email này.'
      ].join('\n\n'),
      `password-reset/${randomUUID()}`,
      'reset'
    )
  }
}

export default new EmailService()
