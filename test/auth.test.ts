import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'readlyst-auth-'));
const { createAccount, hasAccount, setupCode, checkLogin } = await import('../server/auth.ts');

test('the first account needs the setup code, and the code stops mattering afterwards', () => {
  assert.equal(hasAccount(), false);
  const code = setupCode();
  assert.ok(code && code.length >= 10, 'a code is issued on a fresh install');
  assert.equal(setupCode(), code, 'the same code is returned until an account exists');

  // No code, or the wrong one, is refused with 403.
  assert.throws(() => createAccount('owner', 'password1'), (e: { statusCode?: number }) => e.statusCode === 403);
  assert.throws(() => createAccount('owner', 'password1', 'wrong'), (e: { statusCode?: number }) => e.statusCode === 403);
  assert.equal(hasAccount(), false);

  assert.throws(() => createAccount('owner', 'password1', 'wrong'), /new one each time it starts/);

  // The real code creates the account, however it was copied or typed.
  createAccount('owner', 'password1', ` ${code!.toLowerCase().replaceAll('-', ' ')}\n`);
  assert.equal(hasAccount(), true);
  assert.equal(checkLogin('owner', 'password1'), true);

  // Once set up there is no code, and a second setup is refused as already done (409), not for a code.
  assert.equal(setupCode(), null);
  assert.throws(() => createAccount('intruder', 'password2', code!), (e: { statusCode?: number }) => e.statusCode === 409);
});
