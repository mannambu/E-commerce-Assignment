import './setup'
import assert from 'node:assert/strict'
import { test, TestContext } from 'node:test'
import email from '../src/services/email.services'
import { RESET_CODE_EXPIRES_MINUTES } from '../src/constants/password-reset'

function configure(t: TestContext, overrides: Record<string, string | undefined> = {}) {
  for (const [key, value] of Object.entries({
    RESEND_API_KEY: 're_test_only',
    EMAIL_FROM: 'Fitbite <sender@example.com>',
    ...overrides
  })) {
    const previous = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
}

test('reset sends HTTPS with a single recipient, OTP expiry and independent idempotency keys', async (t) => {
  configure(t)
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.resend.com/emails')
    requests.push(init)
    return Response.json({ id: 'accepted-email-id' })
  })
  await email.sendPasswordReset('customer@example.com', '012345')
  await email.sendPasswordReset('customer@example.com', '654321')
  const request = requests[0]
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'error')
  assert.ok(request.signal)
  const headers = new Headers(request.headers)
  assert.equal(headers.get('Authorization'), 'Bearer re_test_only')
  assert.equal(headers.get('Content-Type'), 'application/json')
  assert.notEqual(headers.get('Idempotency-Key'), new Headers(requests[1].headers).get('Idempotency-Key'))
  const message = JSON.parse(String(request.body))
  assert.deepEqual(message.to, ['customer@example.com'])
  assert.equal(message.from, 'Fitbite <sender@example.com>')
  assert.match(message.text, /012345/)
  assert.ok(message.text.includes(`${RESET_CODE_EXPIRES_MINUTES} phút`))
  assert.doesNotMatch(message.text, /https?:|localhost|user_id|forgot_password_token/)
})

test('notifications have stable retry keys and plain text without header injection', async (t) => {
  configure(t)
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(init)
    return Response.json({ id: 'id' })
  })
  const notice = {
    id: '0123456789abcdef01234567',
    title: 'Order\r\nBcc: attacker',
    message: '<script>literal text</script>'
  }
  await email.sendNotification('customer@example.com', notice)
  await email.sendNotification('customer@example.com', notice)
  const message = JSON.parse(String(requests[0].body))
  assert.equal(message.html, undefined)
  assert.doesNotMatch(message.subject, /[\r\n]/)
  assert.match(message.text, /<script>literal text<\/script>/)
  assert.equal(
    new Headers(requests[0].headers).get('Idempotency-Key'),
    new Headers(requests[1].headers).get('Idempotency-Key')
  )
  for (const recipient of ['a@example.com,b@example.com', 'a@example.com\r\nBcc:b@example.com', '', 'invalid']) {
    await assert.rejects(email.sendNotification(recipient, notice), /Invalid/)
    await assert.rejects(email.sendPasswordReset(recipient, '012345'), /Invalid/)
  }
  assert.equal(requests.length, 2)
})

test('provider failures and malformed success never count as accepted or leak secrets in logs', async (t) => {
  configure(t)
  const logs: unknown[][] = []
  t.mock.method(console, 'error', (...args: unknown[]) => {
    logs.push(args)
  })
  for (const status of [401, 403, 429, 500]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'SECRET provider message' }, { status }))
    await assert.rejects(email.sendPasswordReset('customer@example.com', '012345'), {
      code: 'PROVIDER_REJECTED',
      status
    })
  }
  for (const body of [{}, { id: '' }, null]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json(body))
    await assert.rejects(email.sendPasswordReset('customer@example.com', '012345'), { code: 'INVALID_RESPONSE' })
  }
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('SECRET network details')
  })
  await assert.rejects(email.sendPasswordReset('customer@example.com', '012345'), { code: 'NETWORK_OR_RESPONSE_ERROR' })
  assert.doesNotMatch(JSON.stringify(logs), /SECRET|re_test_only|customer@example.com|012345/)
  assert.equal(logs.length, 8)
})

test('stalled HTTPS request is aborted and logged as TIMEOUT', async (t) => {
  configure(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'error', () => {})
  t.mock.method(
    globalThis,
    'fetch',
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
  )
  const result = assert.rejects(email.sendPasswordReset('customer@example.com', '012345'), { code: 'TIMEOUT' })
  t.mock.timers.tick(15000)
  await result
})

test('missing or malformed HTTPS configuration fails before network access', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Must not send')
  })
  for (const overrides of [
    { RESEND_API_KEY: undefined },
    { RESEND_API_KEY: '"re_test"' },
    { RESEND_API_KEY: 're bad' },
    { EMAIL_FROM: undefined },
    { EMAIL_FROM: 'bad' },
    { EMAIL_FROM: 'a@example.com\r\nBcc:b@example.com' }
  ]) {
    await t.test(JSON.stringify(overrides), (child) => {
      configure(child, overrides)
      assert.throws(() => email.getEmailConfig(), { status: 503 })
      assert.throws(() => email.getResetConfig(), { status: 503 })
    })
  }
  assert.equal(fetchMock.mock.callCount(), 0)
})
