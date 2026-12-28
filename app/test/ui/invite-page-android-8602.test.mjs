import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const { showInvite } = await import(pathToFileURL(path.join(root, 'site_official', 'public', 'i', 'i.js')).href)
const page = await import(pathToFileURL(path.join(root, 'site_official', 'public', 'i', 'invite-code.js')).href)
const CODE = 'AbCdEf0123456789_-xyz'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
const LINE_ANDROID = `${ANDROID} Line/14.20.0`
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'

const openHref = (ua, pathname = `/i/${CODE}`) => {
  const els = {}
  for (const id of ['bad', 'code', 'code-row', 'open', 'web', 'copy']) els[id] = { hidden: true, textContent: '', href: '', addEventListener() {} }
  showInvite({ getElementById: id => els[id] }, { pathname, search: '', hash: '' }, ua === undefined ? {} : { userAgent: ua }, { prompt() {} })
  return els.open
}

const manifest = read('app/src-tauri', 'gen/android/app/src/main/AndroidManifest.xml')
const appId = /applicationId\s*=\s*"([^"]+)"/.exec(read('app/src-tauri', 'gen/android/app/build.gradle.kts'))[1]
const intentParts = href => {
  const m = /^intent:\/\/([^/#]+)(\/[^#]*)#Intent;(.*);end$/.exec(href)
  assert.ok(m, `不是 Android 的 intent 連結：${href}`)
  const fields = Object.fromEntries(m[3].split(';').map(kv => kv.split('=')).map(([k, ...v]) => [k, v.join('=')]))
  return { host: m[1], path: m[2], ...fields }
}

test('#8602 手機 App 只接 https 的邀請網址、不接 asn://，所以安卓上「打開 ASN」不能用 asn://', () => {
  assert.doesNotMatch(manifest, /android:scheme="asn"/)
  assert.match(manifest, /android:scheme="https" android:host="myasn\.app" android:pathPrefix="\/i\/"/)
  assert.equal(appId, 'tw.yooliang.asn')
})

test('#8602 安卓（含 LINE 裡的瀏覽器）打開邀請頁：「打開 ASN」指名交給 ASN App 開同一條 https 邀請網址，沒裝就去 Google Play', () => {
  for (const ua of [ANDROID, LINE_ANDROID]) {
    const open = openHref(ua)
    assert.equal(open.hidden, false)
    const it = intentParts(open.href)
    assert.equal(it.scheme, 'https', ua)
    assert.equal(`${it.scheme}://${it.host}${it.path}`, `https://myasn.app/i/${CODE}`, ua)
    assert.equal(it.package, appId, ua)
    assert.equal(decodeURIComponent(it['S.browser_fallback_url']), `https://play.google.com/store/apps/details?id=${appId}`, ua)
    assert.equal(page.inviteCodeFromPage(`${it.path}`).code, CODE, '交給 App 的網址解得回同一個碼')
  }
})

test('#8602 電腦、iPhone 與讀不到瀏覽器資訊時照舊用 asn://invite/', () => {
  for (const ua of [WINDOWS, IPHONE, undefined]) assert.equal(openHref(ua).href, `asn://invite/${CODE}`, String(ua))
})

test('#8602 安卓上連結不完整：一樣不組連結', () => {
  const open = openHref(ANDROID, '/i/短')
  assert.equal(open.href, '')
  assert.equal(open.hidden, true)
})
