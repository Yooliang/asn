import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { endText } from '../../ui/lib/web/web-view-session.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'

const rs = readFileSync(new URL('../../src-tauri/src/view/view_remote.rs', import.meta.url), 'utf8')
const rustText = code => {
  const from = rs.indexOf('pub fn end_text')
  const body = rs.slice(from, rs.indexOf('\n}\n', from))
  return body.match(new RegExp(`"${code}" => "([^"]+)"`))[1]
}

test('#8691 手機被「允許移動設備查看終端」擋下：說是帳號設定、哪個開關、去哪裡打開', () => {
  const text = rustText('mobile_off')
  assert.match(text, /帳號設定/)
  assert.match(text, /「允許移動設備查看終端」/)
  assert.match(text, /「設定 → 安全性」/)
  assert.doesNotMatch(text, /這台電腦/, '看的人手上是手機，不能說成這台電腦')
})

test('#8691 開關名跟安全性頁上的一字不差', () => {
  assert.ok(rustText('mobile_off').includes(`「${CATALOG['settings.security_mobile_view']['zh-Hant']}」`))
  assert.ok(CATALOG['view_end.mobile_off'].en.includes(`"${CATALOG['settings.security_mobile_view'].en}"`))
})

test('#8691 網頁收到同一個原因，說法跟手機一樣；網頁改不了安全性頁，所以寫電腦或手機', () => {
  assert.equal(endText('mobile_off'), rustText('mobile_off'))
  assert.match(endText('mobile_off'), /電腦或手機/)
  assert.match(CATALOG['view_end.mobile_off'].en, /Settings → Security/)
  assert.doesNotMatch(CATALOG['view_end.mobile_off'].en, /This computer/)
})
