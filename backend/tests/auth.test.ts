import './setup'
import { RESET_CODE_EXPIRES_MINUTES } from '../src/constants/password-reset'
import assert from 'node:assert/strict'
import { test, TestContext } from 'node:test'
import { createHash } from 'node:crypto'
import { BSON, Collection, ObjectId, ClientSession } from 'mongodb'
import express, { Request, RequestHandler, Response } from 'express'
import { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import User, { AccountStatus, UserRole } from '../src/models/schemas/User.schema'
import Session from '../src/models/schemas/Session.schema'
import AuditLog from '../src/models/schemas/AuditLog.schema'
import Notification from '../src/models/schemas/Notification.schema'
import { TokenPayload } from '../src/models/requests/User.request'
import database from '../src/services/database.services'
import users from '../src/services/user.services'
import email from '../src/services/email.services'
import orders from '../src/services/orders.services'
import foods from '../src/services/foods.services'
import carts from '../src/services/cart.services'
import tracking from '../src/services/tracking.services'
import usersRouter from '../src/routes/users.routes'
import foodsRouter from '../src/routes/foods.routes'
import ordersRouter from '../src/routes/orders.routes'
import cartRouter from '../src/routes/cart.routes'
import trackingRouter from '../src/routes/tracking.routes'
import reviewsRouter from '../src/routes/reviews.routes'
import adminRouter from '../src/routes/admin.routes'
import { defaultErrorHandler } from '../src/middlewares/errors.middlewares'
import {
  accessTokenValidator,
  refreshTokenValidator,
  isAdminValidator,
  isManagerValidator,
  createUserValidator,
  resetPasswordValidator
} from '../src/middlewares/users.middlewares'
import { hashPassword, verifyPassword, hashToken } from '../src/utils/crypto'
import { getDatabaseConfig } from '../src/utils/database-config'

// Small in-memory MongoDB substitute. Tests use real JWT/Bcrypt and real service logic,
// but do not prove MongoDB transaction/replica-set behavior.
type Doc = Record<string, any>
const copy = (doc: Doc) => BSON.deserialize(BSON.serialize(doc))
const equal = (a: any, b: any) =>
  a instanceof ObjectId ? String(a) === String(b) : a instanceof Date ? Number(a) === Number(b) : a === b
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some((part: Doc) => matches(doc, part))
    const actual = doc[key]
    if (value instanceof RegExp) return typeof actual === 'string' && value.test(actual)
    if (value === null) return actual == null
    if (value && typeof value === 'object' && !(value instanceof ObjectId) && !(value instanceof Date)) {
      return Object.entries(value).every(([op, expected]) => {
        if (op === '$exists') return (actual !== undefined) === expected
        if (op === '$gt') return actual > (expected as any)
        if (op === '$lt') return actual < (expected as any)
        if (op === '$gte') return actual >= (expected as any)
        if (op === '$lte') return actual <= (expected as any)
        if (op === '$in') return (expected as any[]).some((item) => equal(actual, item))
        throw new Error(`Unsupported test operator ${op}`)
      })
    }
    return equal(actual, value)
  })
}

function collection(docs: Doc[]) {
  const update = (filter: Doc, change: Doc) => {
    const doc = docs.find((item) => matches(item, filter))
    if (!doc) return { matchedCount: 0, modifiedCount: 0 }
    Object.assign(doc, change.$set)
    for (const key of Object.keys(change.$unset || {})) delete doc[key]
    for (const [key, value] of Object.entries(change.$inc || {})) doc[key] = (doc[key] || 0) + Number(value)
    for (const key of Object.keys(change.$currentDate || {})) doc[key] = new Date()
    return { matchedCount: 1, modifiedCount: 1 }
  }
  return {
    countDocuments: async (filter: Doc) => docs.filter((doc) => matches(doc, filter)).length,
    find: (filter: Doc, options: Doc = {}) => {
      let found = docs.filter((doc) => matches(doc, filter))
      let skip = 0
      let limit = found.length
      const cursor = {
        sort: (fields: Doc) => {
          found = [...found].sort((a, b) => {
            for (const [key, direction] of Object.entries(fields)) {
              if (!equal(a[key], b[key])) return (a[key] > b[key] ? 1 : -1) * Number(direction)
            }
            return 0
          })
          return cursor
        },
        skip: (value: number) => {
          skip = value
          return cursor
        },
        limit: (value: number) => {
          limit = value
          return cursor
        },
        toArray: async () =>
          found.slice(skip, skip + limit).map((doc) => {
            if (!options.projection) return copy(doc)
            return copy(
              Object.fromEntries(
                Object.keys(options.projection)
                  .filter((key) => key in doc)
                  .map((key) => [key, doc[key]])
              )
            )
          })
      }
      return cursor
    },
    findOne: async (filter: Doc) => {
      const doc = docs.find((item) => matches(item, filter))
      return doc ? copy(doc) : null
    },
    insertOne: async (doc: Doc) => {
      doc._id ||= new ObjectId()
      docs.push(copy(doc))
      return { insertedId: doc._id }
    },
    updateOne: async (filter: Doc, change: Doc) => update(filter, change),
    findOneAndUpdate: async (filter: Doc, change: Doc) => {
      const doc = docs.find((item) => matches(item, filter))
      update(filter, change)
      return doc ? copy(doc) : null
    },
    deleteMany: async (filter: Doc) => {
      for (let i = docs.length - 1; i >= 0; i--) if (matches(docs[i], filter)) docs.splice(i, 1)
    }
  }
}

const password = 'Customer123!'
const legacyHash = createHash('sha256')
  .update(password + process.env.PASSWORD_PEPPER)
  .digest('hex')
function setup(t: TestContext, role = UserRole.CUSTOMER) {
  const account = new User({
    _id: new ObjectId(),
    email: 'customer@example.com',
    username: 'customer',
    password: legacyHash,
    role
  })
  const accounts: Doc[] = [account]
  const sessions: Doc[] = []
  const audits: Doc[] = []
  const notifications: Doc[] = []
  t.mock.getter(database, 'users', () => collection(accounts) as unknown as Collection<User>)
  t.mock.getter(database, 'sessions', () => collection(sessions) as unknown as Collection<Session>)
  t.mock.getter(database, 'auditLogs', () => collection(audits) as unknown as Collection<AuditLog>)
  t.mock.getter(database, 'notifications', () => collection(notifications) as unknown as Collection<Notification>)
  t.mock.method(database, 'withTransaction', async (fn: (session: ClientSession) => Promise<unknown>) =>
    fn({} as ClientSession)
  )
  return { account, accounts, sessions, audits, login: () => users.login({ identifier: account.email, password }) }
}
const decode = (token: string) => jwt.decode(token) as TokenPayload
function run(validator: RequestHandler, request: Partial<Request>) {
  return new Promise<any>((resolve, reject) => {
    Promise.resolve(validator(request as Request, {} as Response, (error) => resolve(error))).catch(reject)
  })
}
const access = (token: string) => run(accessTokenValidator, { headers: { authorization: `Bearer ${token}` } })
const refresh = (token: string) => run(refreshTokenValidator, { body: { refresh_token: token } })

async function startApi(t: TestContext) {
  const app = express()
  app.use(express.json())
  app.use('/users', usersRouter)
  app.use('/foods', foodsRouter)
  app.use('/orders', ordersRouter)
  app.use('/cart', cartRouter)
  app.use('/tracking', trackingRouter)
  app.use('/reviews', reviewsRouter)
  app.use('/admin', adminRouter)
  app.use(defaultErrorHandler)
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      })
  )
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return async (path: string, token?: string, method = 'GET', body?: object) => {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    return { status: response.status, body: (await response.json()) as any }
  }
}

test('session activity extends idle expiry while background access and refresh never extend it', async (t) => {
  const { account, sessions } = setup(t)
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  for (const remember_me of [false, true]) {
    t.mock.timers.setTime(start)
    let tokens = await users.login({ identifier: account.email, password, remember_me })
    const session = sessions[sessions.length - 1]
    const timeout = remember_me ? 7 * 86400000 : 15 * 60000
    const deadline = Math.floor(start / 1000) * 1000 + timeout
    assert.equal(Number(session.exp), deadline)
    t.mock.timers.setTime(start + 10 * 60000)
    await users.validateSession(decode(tokens.access_token))
    tokens = { ...tokens, ...(await users.refreshToken({ refresh_token: tokens.refresh_token })) }
    assert.equal(Number(session.exp), deadline)
    assert.equal(Number(session.last_used_at), start)
    const previous = tokens.refresh_token
    tokens = { ...tokens, ...(await users.recordSessionActivity(previous)) }
    assert.equal(Number(session.exp), deadline + 10 * 60000)
    assert.equal(Number(session.last_used_at), start + 10 * 60000)
    await assert.rejects(users.recordSessionActivity(previous))
    t.mock.timers.setTime(Number(session.exp))
    assert.ok(await access(tokens.access_token))
    await assert.rejects(users.recordSessionActivity(tokens.refresh_token))
    await assert.rejects(users.refreshToken({ refresh_token: tokens.refresh_token }))
  }
})

test('activity cannot revive revoked or legacy-policy sessions and concurrent activity wins once', async (t) => {
  const { login, sessions } = setup(t)
  const tokens = await login()
  const results = await Promise.allSettled([
    users.recordSessionActivity(tokens.refresh_token),
    users.recordSessionActivity(tokens.refresh_token)
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const next = (
    results.find((result) => result.status === 'fulfilled') as PromiseFulfilledResult<
      Awaited<ReturnType<typeof users.recordSessionActivity>>
    >
  ).value
  await users.logout(next.refresh_token)
  await assert.rejects(users.recordSessionActivity(next.refresh_token))
  const legacy = await login()
  delete sessions[sessions.length - 1].policyVersion
  await assert.rejects(users.recordSessionActivity(legacy.refresh_token))
  assert.ok(await access(legacy.access_token))
})

test('login locks for 15 minutes and doubles recurrence within one hour up to two hours', async (t) => {
  const { account } = setup(t)
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  for (const minutes of [15, 30, 60, 120, 120]) {
    // Model a new failed-login batch after a manual unlock, still within the recurrence window.
    account.account_status = AccountStatus.ACTIVE
    delete account.locked_until
    for (let i = 0; i < 5; i++) await assert.rejects(users.login({ identifier: account.email, password: 'Wrong123!' }))
    assert.equal(Number(account.locked_until), start + minutes * 60000)
    assert.equal(account.loginLockMinutes, minutes)
  }
  t.mock.timers.setTime(start + 3 * 3600000)
  for (let i = 0; i < 5; i++) await assert.rejects(users.login({ identifier: account.email, password: 'Wrong123!' }))
  assert.equal(account.loginLockMinutes, 15)
})

test('Bcrypt salts independently, verifies passwords and rejects input above 72 bytes', async () => {
  const first = await hashPassword(password)
  const second = await hashPassword(password)
  assert.match(first, /^\$2[ab]\$12\$/)
  assert.notEqual(first, second)
  assert.equal(await verifyPassword(password, first), true)
  assert.equal(await verifyPassword('Wrong123!', first), false)
  assert.equal(await verifyPassword(password, legacyHash), true)
  await assert.rejects(hashPassword('é'.repeat(40)))
})

test('database configuration requires DB_URI/DB_NAME and preserves the chosen cluster', () => {
  assert.equal(getDatabaseConfig().uri, 'mongodb://127.0.0.1:27017')
  const uri = process.env.DB_URI
  delete process.env.DB_URI
  try {
    assert.throws(getDatabaseConfig, /DB_URI/)
  } finally {
    process.env.DB_URI = uri
  }
})

test('legacy login upgrades password and creates distinct sessions with role/version claims and hashed refresh tokens', async (t) => {
  const { account, sessions, login } = setup(t)
  const first = await login()
  const second = await login()
  assert.match(account.password, /^\$2[ab]\$/)
  assert.notEqual(first.refresh_token, second.refresh_token)
  const decoded = decode(first.access_token)
  assert.equal(decoded.role, UserRole.CUSTOMER)
  assert.equal(decoded.tokenVersion, 0)
  assert.notEqual(decoded.sessionId, decode(second.access_token).sessionId)
  assert.equal(sessions[0].token, hashToken(first.refresh_token))
  assert.equal(await access(first.access_token), undefined)
  assert.equal(await refresh(first.refresh_token), undefined)
})

test('logout rejects both tokens of that session while another session remains active', async (t) => {
  const { login } = setup(t)
  const first = await login()
  const second = await login()
  await users.logout(first.refresh_token)
  assert.equal((await access(first.access_token)).status, 401)
  assert.equal((await refresh(first.refresh_token)).status, 401)
  assert.equal(await access(second.access_token), undefined)
})

test('concurrent refresh succeeds once, rejects reuse and logout still revokes the rotated session', async (t) => {
  const { login, sessions } = setup(t)
  const original = await login()
  const results = await Promise.allSettled(
    [1, 2].map(() => users.refreshToken({ refresh_token: original.refresh_token }))
  )
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const success = results.find((result) => result.status === 'fulfilled') as PromiseFulfilledResult<{
    access_token: string
    refresh_token: string
  }>
  assert.equal(sessions.length, 1)
  assert.equal(decode(success.value.refresh_token).exp, decode(original.refresh_token).exp)
  assert.equal((await refresh(original.refresh_token)).status, 401)
  assert.equal(await refresh(success.value.refresh_token), undefined)
  await users.logout(original.refresh_token) // models a logout already validated before rotation
  assert.equal((await access(success.value.access_token)).status, 401)
})

test('session expiry, changed role/version, tampered and legacy tokens are rejected', async (t) => {
  const { login, account, sessions } = setup(t)
  const tokens = await login()
  account.tokenVersion++
  assert.equal((await access(tokens.access_token)).status, 401)
  account.tokenVersion--
  account.role = UserRole.MANAGER
  assert.equal((await access(tokens.access_token)).status, 401)
  account.role = UserRole.CUSTOMER
  sessions[0].exp = new Date(0)
  assert.equal((await access(tokens.access_token)).status, 401)
  const legacy = jwt.sign({ user_id: account._id, token_type: 0 }, process.env.JWT_SECRET_ACCESS_TOKEN!)
  assert.equal((await access(legacy)).status, 401)
  assert.equal((await access(tokens.access_token + 'changed')).status, 401)
})

test('logout-all revokes every session and increments account version', async (t) => {
  const { login, account, sessions } = setup(t)
  const first = await login()
  const second = await login()
  await users.logoutAll(String(account._id))
  assert.equal(sessions.length, 0)
  assert.equal(account.tokenVersion, 1)
  assert.equal((await access(first.access_token)).status, 401)
  assert.equal((await refresh(second.refresh_token)).status, 401)
})

test('five failed logins revoke old sessions and temporary lock expiry permits login', async (t) => {
  const { account, login } = setup(t)
  const tokens = await login()
  const wrong = () => users.login({ identifier: account.email, password: 'Wrong123!' })
  for (let i = 0; i < 4; i++) await assert.rejects(wrong(), { status: 401 })
  await assert.rejects(wrong(), { status: 400 })
  assert.equal(account.account_status, AccountStatus.LOCKED)
  assert.equal((await access(tokens.access_token)).status, 401)
  account.locked_until = new Date(0)
  const next = await login()
  assert.equal(await access(next.access_token), undefined)
  assert.equal((await access(tokens.access_token)).status, 401)
})

test('forgot-password mails a six-digit code, stores Bcrypt and returns a generic response', async (t) => {
  const { account } = setup(t)
  let sent = ''
  t.mock.method(email, 'getResetConfig', () => ({}))
  const send = t.mock.method(email, 'sendPasswordReset', async (recipient: string, code: string) => {
    assert.equal(recipient, account.email)
    sent = code
  })
  const known = await users.forgotPasswordByEmail(account.email)
  const unknown = await users.forgotPasswordByEmail('missing@example.com')
  assert.deepEqual(known, unknown)
  assert.equal('forgot_password_token' in known, false)
  assert.equal('reset_code' in known, false)
  assert.match(sent, /^\d{6}$/)
  assert.match(account.forgot_password_token, /^\$2[ab]\$12\$/)
  assert.equal(await bcrypt.compare(sent, account.forgot_password_token), true)
  assert.ok(Number(account.forgot_password_expires_at) > Date.now())
  const original = sent
  await users.forgotPasswordByEmail(account.email)
  assert.equal(sent, original) // cooldown
  assert.equal(send.mock.callCount(), 1)
})

test('SMTP failure clears the pending token without disclosing it', async (t) => {
  const { account } = setup(t)
  t.mock.method(email, 'getResetConfig', () => ({}))
  const send = t.mock.method(email, 'sendPasswordReset', async () => {
    throw new Error('SMTP unavailable')
  })
  t.mock.method(console, 'error', () => {})
  const result = await users.forgotPasswordByEmail(account.email)
  assert.equal('forgot_password_token' in result, false)
  assert.equal(account.forgot_password_token, '')
  assert.equal(account.forgot_password_expires_at, undefined)
  await users.forgotPasswordByEmail(account.email)
  assert.equal(send.mock.callCount(), 1) // SMTP failure must not bypass the resend cooldown.
})

test('reset rejects expired/wrong/used codes and revokes all sessions on success', async (t) => {
  const { account, login, sessions } = setup(t)
  const first = await login()
  const second = await login()
  const code = '012345'
  account.forgot_password_token = await bcrypt.hash(code, 12)
  account.forgot_password_expires_at = new Date(0)
  const body = { email: account.email, password: 'NewPassword123!', reset_code: code }
  await assert.rejects(users.resetPassword(body), { status: 401 })
  account.forgot_password_expires_at = new Date(Date.now() + 60000)
  await assert.rejects(users.resetPassword({ ...body, email: 'missing@example.com' }), { status: 401 })
  await assert.rejects(users.resetPassword({ ...body, reset_code: '999999' }), { status: 401 })
  const results = await Promise.allSettled([users.resetPassword(body), users.resetPassword(body)])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(sessions.length, 0)
  assert.equal(account.tokenVersion, 1)
  assert.equal(await verifyPassword(body.password, account.password), true)
  assert.equal(await verifyPassword(password, account.password), false)
  assert.equal((await access(first.access_token)).status, 401)
  assert.equal((await refresh(second.refresh_token)).status, 401)
  await assert.rejects(users.resetPassword(body), { status: 401 })
})

test('reset validation requires email, a six-digit string and a matching valid password', async () => {
  const valid = { email: 'customer@example.com', reset_code: '012345', password, confirm_password: password }
  assert.equal(await run(resetPasswordValidator, { body: { ...valid } }), undefined)
  for (const change of [
    { email: 'bad-email' },
    { reset_code: '12345' },
    { reset_code: '1234567' },
    { reset_code: 123456 },
    { reset_code: undefined },
    { reset_code: 'abcdef' },
    { password: 'short', confirm_password: 'short' },
    { password: 'é'.repeat(40), confirm_password: 'é'.repeat(40) },
    { confirm_password: 'Different123!' }
  ]) {
    const error = await run(resetPasswordValidator, { body: { ...valid, ...change } })
    assert.equal(error.status, 422)
  }
})

test('reset stops after five attempts even for simultaneous requests', async (t) => {
  const { account } = setup(t)
  account.forgot_password_token = await bcrypt.hash('012345', 12)
  account.forgot_password_expires_at = new Date(Date.now() + 60000)
  const body = { email: account.email, password: 'NewPassword123!', reset_code: '999999' }
  const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => users.resetPassword(body)))
  assert.ok(attempts.every((result) => result.status === 'rejected' && result.reason.status === 401))
  assert.equal(account.forgot_password_attempts, 5)
  await assert.rejects(users.resetPassword({ ...body, reset_code: '012345' }), { status: 401 })
  assert.equal(account.password, legacyHash)
})

test('a correct code still works on the fifth allowed attempt', async (t) => {
  const { account } = setup(t)
  account.forgot_password_token = await bcrypt.hash('012345', 12)
  account.forgot_password_expires_at = new Date(Date.now() + 60000)
  account.forgot_password_attempts = 4
  await users.resetPassword({ email: account.email, reset_code: '012345', password: 'NewPassword123!' })
  assert.equal(await verifyPassword('NewPassword123!', account.password), true)
  assert.equal(account.forgot_password_token, '')
})

test('a reset being verified cannot consume a replacement code', async (t) => {
  const { account } = setup(t)
  account.forgot_password_token = await bcrypt.hash('012345', 12)
  account.forgot_password_expires_at = new Date(Date.now() + 60000)
  const replacement = await bcrypt.hash('654321', 12)
  const compare = bcrypt.compare.bind(bcrypt)
  t.mock.method(bcrypt, 'compare', async (code: string, hash: string) => {
    const valid = await compare(code, hash)
    // A resend replaces the database hash while the first request verifies its code.
    account.forgot_password_token = replacement
    account.forgot_password_attempts = 0
    return valid
  })
  await assert.rejects(
    users.resetPassword({ email: account.email, reset_code: '012345', password: 'NewPassword123!' }),
    { status: 401 }
  )
  assert.equal(account.forgot_password_token, replacement)
  assert.equal(account.password, legacyHash)
})

test('resend replaces the previous code and resets the attempt limit, with only one concurrent email', async (t) => {
  const { account } = setup(t)
  const sent: string[] = []
  t.mock.method(email, 'getResetConfig', () => ({}))
  t.mock.method(email, 'sendPasswordReset', async (_recipient: string, code: string) => {
    sent.push(code)
  })
  await users.forgotPasswordByEmail(account.email)
  const oldHash = account.forgot_password_token
  account.forgot_password_attempts = 5
  account.forgot_password_requested_at = new Date(Date.now() - 61000)
  await Promise.all([users.forgotPasswordByEmail(account.email), users.forgotPasswordByEmail(account.email)])
  assert.equal(sent.length, 2)
  assert.notEqual(account.forgot_password_token, oldHash)
  assert.equal(account.forgot_password_attempts, 0)
  assert.equal(await bcrypt.compare(sent[1], account.forgot_password_token), true)
  // Six-digit codes can coincide; only assert rejection when the generated values differ.
  if (sent[0] !== sent[1]) {
    await assert.rejects(users.resetPassword({ email: account.email, reset_code: sent[0], password }), { status: 401 })
  }
  await users.resetPassword({ email: account.email, reset_code: sent[1], password: 'NewPassword123!' })
})

test('HTTP reset works with email and code, rejects the old link body and preserves an Admin lock', async (t) => {
  const { account } = setup(t)
  const api = await startApi(t)
  let code = ''
  t.mock.method(email, 'getResetConfig', () => ({}))
  t.mock.method(email, 'sendPasswordReset', async (_recipient: string, value: string) => {
    code = value
  })
  const request = await api('/users/forgot-password', undefined, 'POST', { email: account.email.toUpperCase() })
  assert.equal(request.status, 200)
  assert.deepEqual(Object.keys(request.body), ['message'])
  assert.match(code, /^\d{6}$/)
  const newPassword = 'NewPassword123!'
  const oldBody = await api('/users/reset-password', undefined, 'POST', {
    user_id: String(account._id),
    forgot_password_token: 'a'.repeat(64),
    password: newPassword,
    confirm_password: newPassword
  })
  assert.equal(oldBody.status, 422)
  account.account_status = AccountStatus.LOCKED
  const body = {
    email: account.email.toUpperCase(),
    reset_code: code,
    password: newPassword,
    confirm_password: newPassword
  }
  assert.equal((await api('/users/reset-password', undefined, 'POST', body)).status, 200)
  assert.equal(account.account_status, AccountStatus.LOCKED)
  assert.equal(account.locked_until, undefined)
  assert.equal((await api('/users/reset-password', undefined, 'POST', body)).status, 401)
  await assert.rejects(users.login({ identifier: account.email, password: newPassword }), { status: 403 })
})

test('HTTP reset preserves a temporary lock and only permits a fresh login after it expires', async (t) => {
  const { account, login, sessions } = setup(t)
  const oldTokens = await login()
  const api = await startApi(t)
  const lockedUntil = new Date(Date.now() + 60000)
  account.account_status = AccountStatus.LOCKED
  account.locked_until = lockedUntil
  account.loginAttempts = 5
  account.forgot_password_token = await bcrypt.hash('012345', 12)
  account.forgot_password_expires_at = new Date(Date.now() + 15 * 60000)
  const newPassword = 'NewPassword123!'

  const response = await api('/users/reset-password', undefined, 'POST', {
    email: account.email,
    reset_code: '012345',
    password: newPassword,
    confirm_password: newPassword
  })
  assert.equal(response.status, 200)
  assert.deepEqual(Object.keys(response.body), ['message'])
  assert.equal(sessions.length, 0)
  assert.equal(account.account_status, AccountStatus.LOCKED)
  assert.equal(Number(account.locked_until), Number(lockedUntil))
  assert.equal(account.loginAttempts, 5)
  await assert.rejects(users.login({ identifier: account.email, password: newPassword }), { status: 400 })

  account.locked_until = new Date(0)
  const fresh = await users.login({ identifier: account.email, password: newPassword })
  assert.equal(await access(fresh.access_token), undefined)
  assert.equal((await access(oldTokens.access_token)).status, 401)
  assert.equal((await refresh(oldTokens.refresh_token)).status, 401)
})

test('public recovery HTTP responses hide account existence and reject invalid input before consuming attempts', async (t) => {
  const { account } = setup(t)
  const api = await startApi(t)
  let code = ''
  t.mock.method(email, 'getResetConfig', () => ({}))
  const send = t.mock.method(email, 'sendPasswordReset', async (_recipient: string, value: string) => {
    code = value
  })
  const startedAt = Date.now()
  const known = await api('/users/forgot-password', undefined, 'POST', { email: account.email })
  assert.equal(known.status, 200)
  assert.deepEqual(Object.keys(known.body), ['message'])
  assert.ok(Number(account.forgot_password_expires_at) >= startedAt + RESET_CODE_EXPIRES_MINUTES * 60000)
  assert.ok(Number(account.forgot_password_expires_at) <= Date.now() + RESET_CODE_EXPIRES_MINUTES * 60000)
  const unknown = await api('/users/forgot-password', undefined, 'POST', { email: 'missing@example.com' })
  const repeated = await api('/users/forgot-password', undefined, 'POST', { email: account.email })
  assert.deepEqual(unknown, known)
  assert.deepEqual(repeated, known)
  assert.equal(send.mock.callCount(), 1)

  const body = {
    email: account.email,
    reset_code: code,
    password: 'NewPassword123!',
    confirm_password: 'Different123!'
  }
  const invalid = await api('/users/reset-password', undefined, 'POST', body)
  assert.equal(invalid.status, 422)
  assert.ok(invalid.body.errors.confirm_password)
  assert.equal(account.forgot_password_attempts, 0)
  assert.equal(account.password, legacyHash)

  const wrongCode = code === '000000' ? '999999' : '000000'
  const rejected = await api('/users/reset-password', undefined, 'POST', {
    ...body,
    reset_code: wrongCode,
    confirm_password: body.password
  })
  assert.equal(rejected.status, 401)
  assert.deepEqual(Object.keys(rejected.body), ['message'])
  assert.equal(account.forgot_password_attempts, 1)
  const success = await api('/users/reset-password', undefined, 'POST', { ...body, confirm_password: body.password })
  assert.equal(success.status, 200)
  assert.deepEqual(Object.keys(success.body), ['message'])
})

test('Admin locks/unlocks with audit, clears temporary lock and cannot revive old sessions', async (t) => {
  const { account, accounts, audits, login } = setup(t)
  const tokens = await login()
  const admin = new User({
    _id: new ObjectId(),
    email: 'admin@example.com',
    password: legacyHash,
    role: UserRole.ADMIN
  })
  accounts.push(admin)
  account.locked_until = new Date(0)
  await users.updateUserStatus(String(account._id), AccountStatus.LOCKED, String(admin._id), 'Vi phạm quy định')
  assert.equal(account.locked_until, undefined)
  await assert.rejects(login(), { status: 403 })
  await users.updateUserStatus(String(account._id), AccountStatus.ACTIVE, String(admin._id), 'Đã xác minh lại')
  assert.equal((await access(tokens.access_token)).status, 401)
  assert.equal(await access((await login()).access_token), undefined)
  assert.deepEqual(
    audits.map((audit) => audit.action),
    ['AccountLocked', 'AccountUnlocked']
  )
  assert.equal(audits[0].reason, 'Vi phạm quy định')
  await assert.rejects(users.updateUserStatus(String(admin._id), AccountStatus.LOCKED, String(admin._id), 'Tự khóa'), {
    status: 409
  })
})

test('only Admin can create internal accounts; Customer creation is denied and passwords are private', async (t) => {
  const { account, accounts, audits } = setup(t, UserRole.ADMIN)
  const body = {
    email: 'manager@example.com',
    username: 'manager',
    password,
    confirm_password: password,
    phone: '0901234567',
    role: UserRole.MANAGER
  }
  const result = await users.createUser(String(account._id), body)
  assert.equal(result.role, UserRole.MANAGER)
  assert.equal('password' in result, false)
  assert.match(accounts[1].password, /^\$2[ab]\$/)
  assert.equal(audits[0].action, 'UserCreated')
  assert.equal(JSON.stringify(audits).includes(password), false)
  await assert.rejects(users.createUser(String(account._id), { ...body, role: UserRole.CUSTOMER }), { status: 403 })
  account.role = UserRole.MANAGER
  await assert.rejects(users.createUser(String(account._id), body), { status: 403 })
  const error = await run(createUserValidator, { body: { ...body, role: UserRole.CUSTOMER } })
  assert.equal(error.status, 422)
})

test('Manager can read all orders but is denied Admin operations; Admin is denied Manager-only guard', async (t) => {
  const { account } = setup(t, UserRole.MANAGER)
  t.mock.getter(database, 'orders', () => ({ find: () => ({ sort: () => ({ toArray: async () => [] }) }) }) as any)
  assert.deepEqual(await orders.getAllOrders(String(account._id)), [])
  const request = { decoded_authorization: { user_id: String(account._id) } as TokenPayload }
  assert.equal((await run(isAdminValidator, request)).status, 403)
  assert.equal(await run(isManagerValidator, request), undefined)
  account.role = UserRole.ADMIN
  assert.equal((await run(isManagerValidator, request)).status, 403)
  account.role = UserRole.CUSTOMER
  await assert.rejects(orders.getAllOrders(String(account._id)), { status: 403 })
})

test('user listing filters, paginates and returns only management fields through the real route', async (t) => {
  const { accounts, login } = setup(t, UserRole.ADMIN)
  for (const [index, name] of ['a.b', 'axb', 'another'].entries()) {
    accounts.push(
      new User({
        _id: new ObjectId(),
        email: `${name}@example.com`,
        username: name,
        password: legacyHash,
        role: index === 2 ? UserRole.CUSTOMER : UserRole.MANAGER,
        account_status: index === 2 ? AccountStatus.LOCKED : AccountStatus.ACTIVE,
        created_at: new Date(2026, 0, index + 1)
      })
    )
  }
  const api = await startApi(t)
  const { access_token } = await login()
  const page = await api('/users?page=2&limit=1', access_token)
  assert.equal(page.status, 200)
  assert.equal(page.body.result.total, 4)
  assert.equal(page.body.result.page, 2)
  assert.equal(page.body.result.items[0].username, 'another')
  assert.deepEqual(
    Object.keys(page.body.result.items[0]).sort(),
    ['_id', 'email', 'username', 'phone', 'role', 'account_status', 'created_at'].sort()
  )
  const filtered = await api('/users?search=A.B&role=Manager&status=Active', access_token)
  assert.equal(filtered.body.result.total, 1)
  assert.equal(filtered.body.result.items[0].username, 'a.b')
  const empty = await api('/users?search=missing', access_token)
  assert.deepEqual(empty.body.result, { items: [], page: 1, limit: 20, total: 0 })
  for (const query of ['page=0', 'page=1.5', 'limit=101', 'role=PT', 'status=Banned']) {
    assert.equal((await api(`/users?${query}`, access_token)).status, 422, query)
  }
  // Express dùng simple query parser: key lạ bị bỏ qua, không được biến thành Mongo filter.
  const injection = await api('/users?role[$ne]=Customer', access_token)
  assert.equal(injection.status, 200)
  assert.equal(injection.body.result.total, 4)
  assert.ok(injection.body.result.items.some((user: User) => user.role === UserRole.ADMIN))
})

test('role changes revoke old sessions, record reasons and leave repeated requests and Admin accounts unchanged', async (t) => {
  const { account: admin, accounts, audits, sessions, login } = setup(t, UserRole.ADMIN)
  const customer = new User({
    _id: new ObjectId(),
    email: 'target@example.com',
    username: 'target',
    password: legacyHash
  })
  accounts.push(customer)
  const oldTokens = await users.login({ identifier: customer.email, password })
  const api = await startApi(t)
  const { access_token } = await login()
  const path = `/users/${customer._id}/role`
  const roleChange = { role: UserRole.MANAGER, reason: '  Phân công phụ trách báo cáo  ' }
  const changed = await api(path, access_token, 'PATCH', roleChange)
  assert.equal(changed.status, 200)
  assert.equal(changed.body.changed, true)
  assert.equal(customer.role, UserRole.MANAGER)
  assert.equal(customer.tokenVersion, 1)
  assert.equal((await access(oldTokens.access_token)).status, 401)
  assert.equal((await refresh(oldTokens.refresh_token)).status, 401)
  assert.equal(audits[0].action, 'RoleChanged')
  assert.equal(audits[0].reason, roleChange.reason.trim())
  assert.deepEqual(audits[0].before, { role: UserRole.CUSTOMER })
  assert.deepEqual(audits[0].after, { role: UserRole.MANAGER })
  const newTokens = await users.login({ identifier: customer.email, password })
  assert.equal(decode(newTokens.access_token).role, UserRole.MANAGER)
  assert.equal((await api(path, access_token, 'PATCH', roleChange)).body.changed, false)
  assert.equal(audits.length, 1)
  assert.equal(await access(newTokens.access_token), undefined)
  assert.equal(sessions.length, 2)
  assert.equal((await api(`/users/${admin._id}/role`, access_token, 'PATCH', roleChange)).status, 409)
  for (const body of [{ role: 'PT', reason: 'test' }, { role: 'Manager' }, { role: 'Manager', reason: '   ' }]) {
    assert.equal((await api(path, access_token, 'PATCH', body)).status, 422)
  }
  assert.equal((await api(`/users/${new ObjectId()}/role`, access_token, 'PATCH', roleChange)).status, 404)
  assert.equal((await api(path, newTokens.access_token, 'PATCH', { role: 'Customer', reason: 'test' })).status, 403)

  // Hạ quyền rồi nâng lại không làm sống lại token cũ.
  await api(path, access_token, 'PATCH', { role: 'Customer', reason: 'Kết thúc nhiệm vụ' })
  await api(path, access_token, 'PATCH', roleChange)
  assert.equal((await access(newTokens.access_token)).status, 401)
  assert.equal(customer.tokenVersion, 3)
  customer.account_status = AccountStatus.LOCKED
  await api(path, access_token, 'PATCH', { role: 'Customer', reason: 'Chuyển quyền khi đang khóa' })
  assert.equal(customer.account_status, AccountStatus.LOCKED)
  await assert.rejects(users.login({ identifier: customer.email, password }), { status: 403 })
})

test('status updates require a reason and repeated status does not revoke a valid session or duplicate audit', async (t) => {
  const { account, accounts, audits, login } = setup(t)
  const tokens = await login()
  const admin = new User({
    _id: new ObjectId(),
    email: 'admin@example.com',
    password: legacyHash,
    role: UserRole.ADMIN
  })
  accounts.push(admin)
  const api = await startApi(t)
  const adminTokens = await users.login({ identifier: admin.email, password })
  const path = `/users/${account._id}/status`
  const unchanged = await api(path, adminTokens.access_token, 'PATCH', { status: 'Active', reason: 'Kiểm tra' })
  assert.equal(unchanged.body.changed, false)
  assert.equal(await access(tokens.access_token), undefined)
  assert.equal(audits.length, 0)
  assert.equal((await api(path, adminTokens.access_token, 'PATCH', { status: 'Locked' })).status, 422)
  const body = { status: 'Locked', reason: 'Đơn giả' }
  assert.equal((await api(path, adminTokens.access_token, 'PATCH', body)).body.changed, true)
  assert.equal((await api(path, adminTokens.access_token, 'PATCH', body)).body.changed, false)
  assert.equal(audits.length, 1)
  assert.equal(audits[0].reason, body.reason)
  assert.equal(account.tokenVersion, 1)

  // Cùng trạng thái Locked nhưng đang khóa tạm: yêu cầu Admin phải bỏ thời hạn mở khóa.
  account.locked_until = new Date(Date.now() + 60000)
  assert.equal((await api(path, adminTokens.access_token, 'PATCH', body)).body.changed, true)
  assert.equal(account.locked_until, undefined)
  assert.equal(account.tokenVersion, 2)
  assert.equal(audits.length, 2)
  assert.ok(audits[1].before.locked_until instanceof Date)
  assert.equal(audits[1].after.locked_until, null)
  await assert.rejects(login(), { status: 403 })
})

test('food catalogue never grants Admin view to logged-out, locked, changed or invalid sessions', async (t) => {
  const { account, login } = setup(t, UserRole.ADMIN)
  t.mock.method(foods, 'getFoods', async (_query, isAdmin) => ({ adminView: isAdmin }) as any)
  const api = await startApi(t)
  const first = await login()
  assert.equal((await api('/foods', first.access_token)).body.result.adminView, true)
  await users.logout(first.refresh_token)
  assert.equal((await api('/foods', first.access_token)).body.result.adminView, false)
  const second = await login()
  account.account_status = AccountStatus.LOCKED
  assert.equal((await api('/foods', second.access_token)).body.result.adminView, false)
  account.account_status = AccountStatus.ACTIVE
  account.tokenVersion++
  assert.equal((await api('/foods', second.access_token)).body.result.adminView, false)
  account.tokenVersion--
  account.role = UserRole.MANAGER
  assert.equal((await api('/foods', second.access_token)).body.result.adminView, false)
  for (const token of [undefined, 'bad-token', first.access_token + 'changed']) {
    const response = await api('/foods', token)
    assert.equal(response.status, 200)
    assert.equal(response.body.result.adminView, false)
  }
  const legacy = jwt.sign(
    { user_id: account._id, role: UserRole.ADMIN, token_type: 0 },
    process.env.JWT_SECRET_ACCESS_TOKEN!
  )
  assert.equal((await api('/foods', legacy)).body.result.adminView, false)
})

test('HTTP routes enforce Customer features, staff read-only orders and ownership', async (t) => {
  const { account, accounts, login } = setup(t)
  const manager = new User({
    _id: new ObjectId(),
    email: 'manager@example.com',
    password: legacyHash,
    role: UserRole.MANAGER
  })
  const admin = new User({
    _id: new ObjectId(),
    email: 'admin@example.com',
    password: legacyHash,
    role: UserRole.ADMIN
  })
  accounts.push(manager, admin)
  const order = { _id: new ObjectId(), userId: account._id, status: 'Pending', deliveries: [] }
  const otherOrder = { _id: new ObjectId(), userId: new ObjectId(), status: 'Pending', deliveries: [] }
  t.mock.getter(database, 'orders', () => collection([order, otherOrder]) as any)
  t.mock.method(carts, 'buildCartSummary', async () => ({}) as any)
  t.mock.method(tracking, 'getDailyCalories', async () => ({}) as any)
  t.mock.method(users, 'getHealthMetrics', async () => ({}) as any)
  const api = await startApi(t)
  const customerToken = (await login()).access_token
  const managerToken = (await users.login({ identifier: manager.email, password })).access_token
  const adminToken = (await users.login({ identifier: admin.email, password })).access_token
  for (const path of ['/cart', '/tracking/calories', '/users/health-metrics', '/orders']) {
    assert.equal((await api(path, customerToken)).status, 200, path)
    for (const token of [managerToken, adminToken]) assert.equal((await api(path, token)).status, 403, path)
    assert.equal((await api(path)).status, 401, path)
  }
  for (const token of [managerToken, adminToken]) {
    assert.equal((await api('/orders/all', token)).status, 200)
    assert.equal((await api(`/orders/${otherOrder._id}`, token)).status, 200)
    assert.equal((await api('/users/health-profile', token, 'POST', {})).status, 403)
    assert.equal((await api('/users/recommendations/meals', token, 'POST', {})).status, 403)
    assert.equal((await api('/reviews', token, 'POST', {})).status, 403)
  }
  assert.equal((await api(`/orders/${order._id}`, customerToken)).status, 200)
  assert.equal((await api(`/orders/${otherOrder._id}`, customerToken)).status, 404)
  assert.equal((await api('/orders/all', customerToken)).status, 403)
  for (const [method, path] of [
    ['GET', '/users'],
    ['POST', '/users'],
    ['POST', '/foods'],
    ['PATCH', `/orders/${order._id}/status`],
    ['PATCH', `/orders/${order._id}/payment-status`],
    ['PATCH', `/orders/${order._id}/cancel`],
    ['DELETE', `/reviews/${new ObjectId()}`]
  ]) {
    assert.equal((await api(path, managerToken, method, method === 'GET' ? undefined : {})).status, 403, path)
  }
})

test('Admin dashboard exposes operational counts only and rejects Customer/Manager', async (t) => {
  const { account, login } = setup(t, UserRole.ADMIN)
  t.mock.getter(database, 'foods', () => ({ countDocuments: async () => 5 }) as any)
  t.mock.getter(
    database,
    'orders',
    () =>
      ({
        aggregate: () => ({
          toArray: async () => [
            { _id: 'Pending', count: 2 },
            { _id: 'Confirmed', count: 3 },
            { _id: 'Completed', count: 4 }
          ]
        })
      }) as any
  )
  const api = await startApi(t)
  const response = await api('/admin/dashboard-stats', (await login()).access_token)
  assert.equal(response.status, 200)
  assert.deepEqual(response.body.result, {
    users: { customers: 0 },
    products: { foods: 5 },
    orders: {
      total: 9,
      byStatus: {
        Pending: 2,
        Confirmed: 3,
        Cooking: 0,
        Ready: 0,
        Failed: 0,
        Delivering: 0,
        Completed: 4,
        Cancelled: 0,
        Rejected: 0
      }
    }
  })
  for (const role of [UserRole.MANAGER, UserRole.CUSTOMER]) {
    account.role = role
    assert.equal((await api('/admin/dashboard-stats', (await login()).access_token)).status, 403)
  }
})
