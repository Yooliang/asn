import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { AsnAcctDone } from '../../ui/parts/account-dialogs.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { SWITCH_NOT_ALLOWED_TEXT, switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { LOGIN_TEXT } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { TEXT as KNOWN_TEXT } from '../../ui/lib/device/known-peers.mjs'
import { TEXT as PEER_TEXT } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'
import { ADVANCED_TEXT, ADVANCED_VENDORS } from '../../ui/lib/settings/advanced.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { USAGE_TEXT } from '../../ui/lib/usage/usage-model.mjs'
import { restartAsnText, TREE_TEXT } from '../../ui/lib/tasks/task-tree.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8')

test('#7283 沒登入時切換帳號：兩處同一句，指到有登入的「設定 → 個人」', () => {
  const words = '尚未登入，請先到「設定 → 個人」登入。'
  assert.equal(acctErrorText(new Error('acct_switch HTTP 401 unauthorized')), words)
  assert.equal(switchFailReason({ error: 'acct_switch HTTP 401 unauthorized' }), words)
})

test('#7283 手機替電腦登入：手機的確認與電腦拒絕的那句，寫的都是那個開關真正的名字', () => {
  const refuse = /pub const NOT_ALLOWED_TEXT: &str = "([^"]+)"/.exec(read('src-tauri/src/device/device_relay.rs'))[1]
  for (const t of [LOGIN_TEXT.confirmNeed, refuse]) assert.ok(t.includes(`「${KNOWN_TEXT.loginOk}」`), t)
})

test('#7283 重新登入時那台沒裝 Claude Code：叫人先裝，不叫人開沒有畫面的開關', () => {
  const words = /pub const REFUSE_NOT_INSTALLED: &str = "([^"]+)"/.exec(read('src-tauri/src/vendors/claude/claude_setup.rs'))[1]
  assert.match(words, /請先在這台電腦安裝/)
  assert.doesNotMatch(words, /允許從手機/)
})

test('#7283 別台切好帳號的通知：要關的開關寫真正的名字與那一頁', () => {
  for (const vendor of ['claude', 'grok']) {
    const m = mountComponent(AsnAcctDone, { item: { id: '1', vendor, fromLabel: '手機', email: 'a@b.c' } })
    try { assert.match(document.body.textContent, new RegExp(`到 設定 → 安全性 關掉「${SECURITY_TEXT.allowSwitch}」`), vendor) } finally { m.unmount() }
  }
})

test('#7283 那台不給切換帳號、手機核對電腦指紋：寫得出哪一頁、哪個開關，那裡真的有', () => {
  assert.equal(SWITCH_NOT_ALLOWED_TEXT, `那台沒有允許切換帳號，請到那台的 設定 → 安全性 打開「${SECURITY_TEXT.allowSwitch}」。`)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /<asn-setting-row :label="SECURITY_TEXT\.allowSwitch"/)
  assert.ok(PEER_TEXT.sheetBody.includes(`設定 → 設備，開那台自己的「${PEER_TEXT.detail}」，按開「${KNOWN_TEXT.ownFpToggle}」`))
  assert.match(read('ui/parts/device-desk.mjs'), /<details v-if="dev\.self && deviceFp">\s*<summary>\{\{ KNOWN\.ownFpToggle \}\}/)
})

test('#7283 自動交接沒開的說明、重啟前的提醒：寫的是畫面上那一區、那顆鈕的名字', () => {
  const claude = ADVANCED_VENDORS.find(v => v.key === 'claude').title
  assert.ok(USAGE_TEXT.compactTipLines(null).join('').includes(`設定 → ${ADVANCED_TEXT.title} → ${claude}，打開「${ADVANCED_TEXT.handoff}」裡的「壓縮」`))
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /:title="ADVANCED_TEXT\.handoff"[\s\S]{0,200}<asn-setting-row label="壓縮">/)
  assert.ok(restartAsnText('', 1).includes(`終端服務那一列的「${TREE_TEXT.restart}」`))
})

test('#7283 畫面上寫「設定 → 某頁」的，那一頁都要真的在設定清單裡', () => {
  const pages = [...SETTING_CATS.map(c => c.title), '應用程式']
  const files = fs.readdirSync(path.join(APP, 'ui'), { recursive: true }).map(String).filter(f => /\.(mjs|js|html)$/.test(f) && !f.includes('vendor'))
  const seen = [], bad = []
  for (const f of files) {
    for (const line of read('ui', f).split('\n').filter(l => !/^\s*(\/\/|\/?\*)/.test(l))) {
      for (const [, rest] of line.matchAll(/(?<!進階)設定 → (.{2,12})/g)) {
        seen.push(rest)
        if (!pages.some(p => rest.startsWith(p))) bad.push(`${f}：設定 → ${rest}`)
      }
    }
  }
  assert.ok(seen.length > 10, `只找到 ${seen.length} 處，規則可能壞了`)
  assert.deepEqual(bad, [])
})
