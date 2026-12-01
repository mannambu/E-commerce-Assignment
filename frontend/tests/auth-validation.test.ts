import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usernameSchema } from '../src/lib/auth-validation.ts';

test('registration accepts only 3–30 ASCII letters and digits', () => {
  for (const value of ['An123', 'abc', '123', 'a'.repeat(30)]) {
    assert.equal(usernameSchema.safeParse(value).success, true, value);
  }
  for (const value of ['ab', 'a'.repeat(31), 'Nguyễn', 'Đang', 'user_name', 'a.b', 'a-b', 'a b', ' abc', 'abc ', 'abc\n', 'e\u0301ab', '用户123', 'abc😀']) {
    assert.equal(usernameSchema.safeParse(value).success, false, value);
  }
});
