import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const OLD = /(?<![\w-])(aero-btn|m-btn|gs-btn)(?![\w-])/

test('#2105 重新登入提醒條與帳號動作手機版：不再有舊按鈕 class，都用共用按鈕', () => {
  for (const f of ['lib/account/relogin-bar.mjs', 'parts/account-action.mjs']) {
    const s = read(f)
    assert.ok(!OLD.test(s), `${f} 還有舊按鈕 class`)
    assert.match(s, /<asn-button\b/, `${f} 沒用共用按鈕`)
    assert.match(s, /components: \{[^}]*AsnButton/, `${f} 沒自己登記共用按鈕`)
    assert.match(s, /import \{[^}]*AsnButton[^}]*\} from '[^']*core\/ui-kit\.mjs'/, `${f} 沒引入共用按鈕`)
  }
})

test('#2105 重新登入提醒條：知道了次要級在左、登入主要級在右，定位 class 與事件不變', () => {
  const s = read('lib/account/relogin-bar.mjs')
  assert.match(s, /<asn-button level="primary" :class="variant === 'phone' \? 'm-upd-btn' : 'upd-btn'" @click\.stop="\$emit\('login'\)">/)
  assert.match(s, /<asn-button :class="variant === 'phone' \? 'm-upd-btn' : 'upd-btn'" @click\.stop="\$emit\('dismiss'\)">/)
  assert.ok(s.indexOf("$emit('dismiss')") < s.indexOf("$emit('login')"), '知道了在登入左邊')
})

test('#2105 帳號動作手機版：確認與開啟登入頁主要級、先不要與關閉次要級，取消在左、確定在右', () => {
  const s = read('parts/account-action.mjs')
  const stack = s.slice(s.indexOf('<div class="m-dv-setup"'))
  assert.match(stack, /<asn-button @click="\$emit\('no'\)">\{\{ no \}\}<\/asn-button><asn-button level="primary" @click="\$emit\('yes'\)">\{\{ yes \}\}<\/asn-button>/)
  assert.match(stack, /<asn-button level="primary" class="m-btn-big" @click="\$emit\('open'\)">\{\{ open \}\}<\/asn-button>/)
  assert.match(stack, /<asn-button @click="\$emit\('close'\)">\{\{ close \}\}<\/asn-button>/)
})

test('#2105 外觀檔的 upd-btn 規則不能套到共用按鈕，免得蓋掉主要級', () => {
  for (const f of ['themes/shared/skin-common.css', 'themes/modern/modern.css', 'themes/line/line.css']) {
    const s = read(f)
    assert.ok(s.includes('.upd-btn:not(.asn-btn)'), `${f} 沒排除共用按鈕`)
    assert.ok(!/\.upd-btn(?!:not\(\.asn-btn\))/.test(s), `${f} 還有會套到共用按鈕的 upd-btn 規則`)
  }
})
