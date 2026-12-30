import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')

test('#2105 通知頁待處理列改用共用按鈕，舊 class 歸零', () => {
  const src = read('parts/notice-page.mjs')
  assert.ok(!/\b(aero-btn|m-btn|gs-btn)\b/.test(src), 'notice-page 還有舊按鈕 class')
  assert.match(src, /import \{ AsnButton, AsnStatus \} from '\.\.\/lib\/core\/ui-kit\.mjs'/)
  assert.match(src, /components: \{ AsnButton, AsnStatus, AsnNoticeFeedList, AsnNoticeHidden, AsnPhoneHead, LineIcon \}/)
  assert.match(src, /<asn-button @click="\$emit\('go', m\.go\)">\{\{ m\.go\.label \}\}<\/asn-button>/)
})
