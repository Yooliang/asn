import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const rust = f => readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('_8283_帳號停用：電腦版與無畫面主機是同一句', () => {
  const text = /pub const TENANT_INACTIVE_TEXT: &str = "([^"]+)";/.exec(rust('relay/errors.rs'))?.[1]
  assert.equal(text, '這個帳號目前停用中')
  for (const f of ['accounts/account.rs', 'device/device_login.rs']) {
    assert.match(rust(f), /"tenant_inactive" => crate::relay::TENANT_INACTIVE_TEXT\b/, f)
    assert.equal(rust(f).includes('"這個帳號目前停用中"'), false, `${f} 不另寫一份`)
  }
})
