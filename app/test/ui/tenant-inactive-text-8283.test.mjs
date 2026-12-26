import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { errorText } from '../../../site_official/public/link/logic.mjs'

const rust = f => readFileSync(new URL(`../../src-tauri/src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('_8283_帳號停用：電腦版、無畫面主機、核准網頁是同一句', () => {
  const text = /pub const TENANT_INACTIVE_TEXT: &str = "([^"]+)";/.exec(rust('relay/errors.rs'))?.[1]
  assert.equal(text, '這個帳號目前停用中')
  assert.equal(errorText('tenant_inactive'), text, '核准網頁同字')
  for (const f of ['accounts/account.rs', 'device/device_login.rs']) {
    assert.match(rust(f), /"tenant_inactive" => crate::relay::TENANT_INACTIVE_TEXT\b/, f)
    assert.equal(rust(f).includes('"這個帳號目前停用中"'), false, `${f} 不另寫一份`)
  }
})
