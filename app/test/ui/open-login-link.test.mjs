// 手機上「開啟登入頁」按不下去：WebView 不認 target=_blank，外開連結一律要走 openLink（系統 Intent）。
// 守門：畫面檔裡不准再有 target="_blank" 的裸連結。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LOGIN_TEXT } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { TEXT as SECRET_TEXT } from '../../ui/lib/notice/secret-ask.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const UI = new URL('../../ui/', import.meta.url)
const read = p => fs.readFileSync(new URL(p, UI), 'utf8').replace(/\r\n/g, '\n')
const html = read('pages/m/m.html')
const js = jsSource('ui/pages/m/m.js')
// #1763 C8b：登入顯示區的「開啟登入頁」鈕畫在共用元件裡（發出 open 事件），m.html 的元件標籤用 @open 接到 loginOpenPage
const part = read('parts/account-action.mjs')

// 取出含某段文字的那個標籤（從 < 到 >，不跨行）
const tagWith = (src, needle) => {
  const at = src.indexOf(needle)
  assert.ok(at >= 0, `找不到 ${needle}`)
  const s = src.lastIndexOf('<', at), e = src.indexOf('>', at)
  return src.slice(s, e + 1)
}

test('① 重新登入頁與密碼請求框的「開啟登入頁」是按鈕，不是 target=_blank 的連結', () => {
  const login = tagWith(part, `$emit('open')`)
  const secret = tagWith(html, 'secOpenPage')
  assert.match(login, /^<asn-button /)
  assert.match(login, /class="m-btn-big"/)
  assert.match(secret, /^<button type="button"/)
  assert.match(secret, /m-btn m-btn-big/)
  for (const t of [login, secret]) {
    assert.doesNotMatch(t, /target=/)
    assert.doesNotMatch(t, /href=/)
  }
  assert.match(tagWith(html, '@open="loginOpenPage"'), /^<asn-account-action /, 'm.html 把元件的 open 事件接到 loginOpenPage')
})

test('② 點了用正確的網址呼叫 openLink（重新登入頁用 loginSt.url、密碼請求框用 sec.cur.link）', () => {
  assert.match(js, /const loginOpenPage = async \(\) => \{\s*const url = loginSt\.url[\s\S]*?await openLoginPage\(url, LOGIN_TEXT\.openFail\)/)
  assert.match(js, /const secOpenPage = async \(\) => \{\s*const url = sec\.cur\?\.link[\s\S]*?await openLoginPage\(url, SECRET_TEXT\.openFail\)/)
  assert.match(js, /const openLoginPage = async \(url, failText\) => \{\s*try \{ await openLink\(url\); return '' \}/)
})

test('③ 開失敗：框裡顯示白話、原文進 console.info、按鈕仍在', () => {
  // 失敗：原因進 console.info（網址遮掉，登入網址不進 log），回白話給畫面
  assert.match(js, /catch \(e\) \{ console\.info\('\[ASN\] 開啟登入頁失敗', String\(e\?\.message \?\? e\)\.split\(url\)\.join\('（網址略）'\)\); return failText \}/)
  assert.match(js, /openErr = await openLoginPage\(url, LOGIN_TEXT\.openFail\)/)
  assert.match(js, /openErr = await openLoginPage\(url, SECRET_TEXT\.openFail\)/)
  // 按鈕不因失敗而消失或停用
  assert.doesNotMatch(tagWith(part, `$emit('open')`), /v-if|:disabled/)
  assert.doesNotMatch(tagWith(html, 'secOpenPage'), /:disabled/)
  for (const t of [LOGIN_TEXT.openFail, SECRET_TEXT.openFail]) {
    assert.match(t, /開不了登入頁/)
    assert.doesNotMatch(t, /Error|exception|\b\d{3}\b|invoke|open_link/i)
  }
  // 授權碼與網址的處理照舊：到期清掉
  assert.match(js, /const loginWipe = \(\) => \{ Object\.assign\(loginSt, \{ url: '', code: ''/)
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
  assert.ok(files.includes('pages/m/m.html') && files.includes('pages/list/list.html') && files.includes('lib/launch/connect-tools.mjs'))
  const bad = files.filter(f => /target\s*=\s*\\?["']_blank/.test(read(f)))
  assert.deepEqual(bad, [], `這些檔還有 target="_blank" 的裸連結：${bad.join('、')}`)
})
