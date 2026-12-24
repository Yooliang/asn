import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const panel = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const readers = fs.readFileSync(new URL('../../ui/lib/account/quota-readers.mjs', import.meta.url), 'utf8')

const between = (from, to) => panel.slice(panel.indexOf(from), panel.indexOf(to, panel.indexOf(from)))

test('#2425 設定頁帳號區：目前帳號的兩則提示走 AsnNote 與 AsnStatus，不再掛 acct-warn', () => {
  const area = between('<div class="dv-acctnotes"', '<asn-account-list')
  assert.doesNotMatch(area, /acct-warn/)
  assert.match(area, /<asn-note v-if="st\.accounts\.current && !st\.accounts\.current\.saved">/)
  assert.match(area, /<asn-status v-else-if="st\.accounts\.currentErr" kind="fail"/)
})

test('#2425 設定頁額度分享：結果走 AsnStatus（撤銷成功 ok、其餘 fail），查詢代碼是資料、不掛 role', () => {
  const area = between('<template #foot>', '</asn-account-card>')
  assert.match(area, /<asn-status class="dv-sharemsg"[^>]*:kind="st\.quotaReaders\.shareMsg\.ok \? 'ok' : 'fail'"/)
  assert.doesNotMatch(area, /<small class="dv-sharemsg"/)
  assert.match(area, /<div class="dv-code" aria-live="polite"/)
  assert.doesNotMatch(area, /class="dv-code" role=/)
  assert.match(readers, /s\.shareMsg = \{ key, text: QUOTA_TEXT\.revoked, ok: true \}/)
  assert.match(readers, /s\.shareMsg = \{ key, text \}/)
})

test('#2425 設定頁工作管理員：重複提示、錯誤、備註、確認框的提示都走共用元件', () => {
  const area = between('<div class="tm" v-if=', '</asn-dialog>')
  for (const old of ['tm-warn', 'tm-err', 'tm-line', 'launch-notice-body', 'partner-err']) assert.ok(!area.includes(old), old + ' 已換掉')
  assert.match(area, /<asn-note v-if="st\.taskMgr\.dupBanner">/)
  assert.match(area, /<asn-status v-if="st\.taskMgr\.error" kind="fail" :text="st\.taskMgr\.error">/)
  assert.match(area, /<asn-note v-if="st\.taskMgr\.note">/)
  assert.match(area, /<asn-note v-if="st\.taskMgr\.wakeNote">/)
  assert.match(area, /<asn-note v-for="n in st\.taskMgr\.confirm\.notes" :key="n">/)
  assert.match(area, /<asn-status v-if="st\.taskMgr\.confirm\.result" :kind="st\.taskMgr\.confirm\.busy \? 'busy' : 'fail'" :text="st\.taskMgr\.confirm\.result">/)
})

test('#2425 工作管理員的舊提示樣式規則已清掉，沒有留下死規則', () => {
  const root = new URL('../../ui/', import.meta.url)
  const files = ['parts/style-settings.css', 'themes/aero/aero.css', 'themes/line/line.css', 'themes/modern/modern.css']
  for (const f of files) {
    const css = fs.readFileSync(new URL(f, root), 'utf8')
    assert.doesNotMatch(css, /\.tm-(warn|err|line)\b/, f)
  }
})
