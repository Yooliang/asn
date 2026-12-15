import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const panel = read('ui/lib/settings/settings-panel.mjs')

test('#2425 自動重開已暫停：走 AsnNote 的 warn，恢復鈕放在動作插槽，忙碌時不能按', () => {
  assert.match(panel, /<asn-note kind="warn" v-if="st\.guard\.paused">\{\{ st\.guard\.paused \}\}<template #action><asn-button :disabled="st\.guard\.busy" @click="act\('guard-resume'\)">恢復自動重開<\/asn-button><\/template><\/asn-note>/)
  assert.ok(!panel.includes('guard-paused'))
})

test('#2425 終端伺服器與金鑰保護的說明走 AsnNote（info）', () => {
  assert.match(panel, /<asn-note v-if="termServerWhyLine\(st\.bridge\)">/)
  assert.match(panel, /<asn-note v-if="keyProtectionNote\(st\.bridge\.keyProtection\)">/)
  assert.ok(!panel.includes('term-server-why'))
})

test('#2425 啟動設定：訊息與用量讀取失敗走 AsnStatus，空資料夾清單走 empty，上限說明走 AsnNote', () => {
  assert.match(panel, /<asn-status v-if="st\.launch\.cwdMsg" kind="fail" :text="st\.launch\.cwdMsg">/)
  assert.match(panel, /<asn-status v-if="st\.launch\.msg" kind="fail" :text="st\.launch\.msg">/)
  assert.match(panel, /<asn-status v-if="st\.usage\.error" kind="fail" :text="st\.usage\.error">/)
  assert.match(panel, /<asn-status v-else kind="empty" text="還沒有加入資料夾/)
  assert.match(panel, /<asn-note id="set-note-launch-max">/)
  assert.ok(!/class="acct-warn"|class="set-note"/.test(panel))
})

test('#2425 工具列的說明與安裝區：舊 class 換成版面用的名字，樣式規則跟著改、沒有死規則', () => {
  assert.match(panel, /<asn-note class="launch-state" v-else>/)
  assert.equal(panel.split('class="launch-install-box"').length - 1, 3)
  assert.ok(!/launch-hint|launch-install-note/.test(panel))
  const css = read('ui/parts/style-settings.css')
  assert.match(css, /\.launch-tools \.launch-state\{/)
  assert.match(css, /\.launch-tools \.launch-install-box\{/)
  assert.ok(!/launch-hint|launch-install-note/.test(css))
  assert.ok(!/\.set-note/.test(read('ui/themes/line/line.css')))
})
