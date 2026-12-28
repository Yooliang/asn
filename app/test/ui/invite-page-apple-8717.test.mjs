import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const { showInvite } = await import(pathToFileURL(path.join(root, 'site_official', 'public', 'i', 'i.js')).href)
const CODE = 'AbCdEf0123456789_-xyz'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const LINE_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.20.0'
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
const IDS = ['bad', 'code', 'code-row', 'open', 'web', 'copy', 'steps', 'no-app']

const pageFor = (ua, pathname = `/i/${CODE}`) => {
  const els = {}
  for (const id of IDS) els[id] = { hidden: id !== 'steps', textContent: '', href: '', addEventListener() {} }
  showInvite({ getElementById: id => els[id] }, { pathname, search: '', hash: '' }, ua === undefined ? {} : { userAgent: ua }, { prompt() {} })
  return els
}

test('#8717 蘋果設備（iPhone、iPad、報成 Mac 的 iPad、Mac）沒有 ASN App：不顯示「打開 ASN」，換成網頁版加入的說明', () => {
  for (const ua of [IPHONE, LINE_IPHONE, IPAD, IPAD_AS_MAC]) {
    const els = pageFor(ua)
    assert.equal(els.open.hidden, true, ua)
    assert.equal(els.open.href, '', ua)
    assert.equal(els.web.hidden, false, ua)
    assert.equal(els.copy.hidden, false, ua)
    assert.equal(els.steps.hidden, true, ua)
    assert.equal(els['no-app'].hidden, false, ua)
  }
})

test('#8717 Windows、Linux、安卓照舊顯示「打開 ASN」與原本的說明', () => {
  for (const ua of [WINDOWS, LINUX, ANDROID, undefined]) {
    const els = pageFor(ua)
    assert.equal(els.open.hidden, false, String(ua))
    assert.notEqual(els.open.href, '', String(ua))
    assert.equal(els.steps.hidden, false, String(ua))
    assert.equal(els['no-app'].hidden, true, String(ua))
  }
})

test('#8717 蘋果設備上連結不完整：照舊只說連結不完整，不露出說明與按鈕', () => {
  const els = pageFor(IPHONE, '/i/短')
  assert.equal(els.bad.hidden, false)
  for (const id of ['open', 'web', 'copy', 'no-app']) assert.equal(els[id].hidden, true, id)
})

test('#7437 連結不完整時上面沒有按鈕，教人按按鈕的步驟也收起來，只留「請再要一次」；每一種裝置都一樣', () => {
  for (const ua of [IPHONE, WINDOWS, LINUX, ANDROID, undefined]) {
    const els = pageFor(ua, '/i/短')
    assert.deepEqual(IDS.filter(id => !els[id].hidden), ['bad'], String(ua))
  }
})

test('#8717 邀請頁有那一句說明，叫人按「用網頁版加入」；說明清單有 id 可以收起來', () => {
  const html = read('site_official', 'public', 'i', 'index.html')
  assert.match(html, /<p class="invite-no-app" id="no-app" hidden>[^<]*iPhone、iPad 和 Mac[^<]*「用網頁版加入」[^<]*<\/p>/)
  assert.match(html, /<ol class="invite-steps" id="steps">/)
})
