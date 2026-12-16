import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const OLD = /(?<![\w-])(aero-btn|m-btn|gs-btn)(?![\w-])/

test('#2105 帳號動作手機版：不再有舊按鈕 class，都用共用按鈕', () => {
  for (const f of ['parts/account-action.mjs']) {
    const s = read(f)
    assert.ok(!OLD.test(s), `${f} 還有舊按鈕 class`)
    assert.match(s, /<asn-button\b/, `${f} 沒用共用按鈕`)
    assert.match(s, /components: \{[^}]*AsnButton/, `${f} 沒自己登記共用按鈕`)
    assert.match(s, /import \{[^}]*AsnButton[^}]*\} from '[^']*core\/ui-kit\.mjs'/, `${f} 沒引入共用按鈕`)
  }
})

test('#2105 帳號動作手機版：確認與開啟登入頁主要級、先不要與關閉次要級，取消在左、確定在右', () => {
  const s = read('parts/account-action.mjs')
  const stack = s.slice(s.indexOf('<div class="m-dv-setup"'))
  assert.match(stack, /<asn-button @click="\$emit\('no'\)">\{\{ no \}\}<\/asn-button><asn-button level="primary" @click="\$emit\('yes'\)">\{\{ yes \}\}<\/asn-button>/)
  assert.match(stack, /<asn-button level="primary" class="m-btn-big" @click="\$emit\('open'\)">\{\{ open \}\}<\/asn-button>/)
  assert.match(stack, /<asn-button @click="\$emit\('close'\)">\{\{ close \}\}<\/asn-button>/)
})

