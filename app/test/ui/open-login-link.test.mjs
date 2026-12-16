// 手機上「開啟登入頁」按不下去：WebView 不認 target=_blank，外開連結一律要走 openLink（系統 Intent）。
// 守門：畫面檔裡不准再有 target="_blank" 的裸連結。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LOGIN_TEXT } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { TEXT as SECRET_TEXT } from '../../ui/lib/notice/secret-ask.mjs'

const UI = new URL('../../ui/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, UI), 'utf8').replace(/\r\n/g, '\n')
const part = read('parts/account-action.mjs')
const secretSheet = read('parts/secret-sheet.mjs')
const reloginSheet = read('parts/relogin-drawer.mjs')
const reloginDrawer = read('lib/account/relogin-drawer.mjs')
const askSheets = read('lib/notice/ask-sheets.mjs')
const narrowAsks = read('pages/list/use-narrow-asks.mjs')

const tagWith = (src, needle) => {
  const at = src.indexOf(needle)
  assert.ok(at >= 0, `找不到 ${needle}`)
  const s = src.lastIndexOf('<', at), e = src.indexOf('>', at)
  return src.slice(s, e + 1)
}

test('① 重新登入頁與密碼請求框的「開啟登入頁」是按鈕，不是 target=_blank 的連結', () => {
  const login = tagWith(part, `$emit('open')`)
  const secret = tagWith(secretSheet, 'secOpenPage')
  const relogin = tagWith(reloginSheet, 'flow.openLink()')
  assert.match(login, /^<asn-button /)
  assert.match(login, /class="m-btn-big"/)
  assert.match(secret, /^<asn-button /)
  assert.match(secret, /class="m-secret-open"/)
  assert.match(relogin, /^<asn-button /)
  assert.match(relogin, /class="m-rl-big"/)
  for (const t of [login, secret, relogin]) {
    assert.doesNotMatch(t, /target=/)
    assert.doesNotMatch(t, /href=/)
  }
})

test('② 點了用正確的網址呼叫 openLink（重新登入頁用 loginSt.url、密碼請求框用 sec.cur.link）', () => {
  assert.match(reloginDrawer, /const openLink = async \(\) => \{ if \(s\.req\?\.link\) s\.openErr = await openPage\(s\.req\.link\) \}/)
  assert.match(askSheets, /const secOpenPage = async \(\) => \{\s*const url = sec\.cur\?\.link[\s\S]*?await openPage\(url, SECRET_TEXT\.openFail\)/)
  assert.match(narrowAsks, /const openPage = async \(url, failText\) => \{\s*try \{ await openLink\(url\); return '' \}/)
})

test('③ 開失敗：框裡顯示白話、原文進 console.info、按鈕仍在', () => {
  assert.match(narrowAsks, /catch \(e\) \{ console\.info\('\[ASN\] 開啟登入頁失敗', String\(e\?\.message \?\? e\)\.split\(url\)\.join\('（網址略）'\)\); return failText \}/)
  assert.match(narrowAsks, /openPage: url => openPage\(url, SECRET_TEXT\.openFail\)/)
  assert.match(askSheets, /sec\.openErr = await openPage\(url, SECRET_TEXT\.openFail\)/)
  assert.doesNotMatch(tagWith(part, `$emit('open')`), /v-if|:disabled/)
  assert.doesNotMatch(tagWith(secretSheet, 'secOpenPage'), /:disabled/)
  assert.doesNotMatch(tagWith(reloginSheet, 'flow.openLink()'), /:disabled/)
  for (const t of [LOGIN_TEXT.openFail, SECRET_TEXT.openFail]) {
    assert.match(t, /開不了登入頁/)
    assert.doesNotMatch(t, /Error|exception|\b\d{3}\b|invoke|open_link/i)
  }
})

test('④ 守門：畫面檔與會產生連結的模板字串，不准再有 target="_blank"', () => {
  const files = []
  const walk = dir => {
    for (const ent of fs.readdirSync(new URL(dir, UI), { withFileTypes: true })) {
      const rel = `${dir}${ent.name}`
      if (ent.isDirectory()) { if (ent.name !== 'vendor' && ent.name !== 'node_modules') walk(`${rel}/`) }
      else if (/\.(html|mjs|js)$/.test(ent.name)) files.push(rel)
    }
  }
  walk('')
  assert.ok(files.includes('pages/list/list.html') && files.includes('lib/launch/connect-tools.mjs'))
  const bad = files.filter(f => /target\s*=\s*\\?["']_blank/.test(read(f)))
  assert.deepEqual(bad, [], `這些檔還有 target="_blank" 的裸連結：${bad.join('、')}`)
})
