import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnWebLoginGate } from '../../ui/parts/web-login-gate.mjs'
import { inAppView } from '../../ui/pages/list/web-login-mount.mjs'
import { COPY_URL_HINT, OPENED_OUTSIDE_KEY, STAYED_HINT, inAppOf, takeOpenedOutside, withoutOutsideParam } from '../../ui/lib/web/in-app-browser.mjs'
import { CHAT_LINK_KEY } from '../../ui/lib/web/web-chat-link.mjs'
import { COPY_FAILED_TEXT } from '../../ui/lib/chat/copy-actions.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const UA = {
  lineIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.9.1',
  lineAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 Line/14.12.2/IAB',
  facebookIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/476.0.0.49.111;FBBV/645455563;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/zh_TW;FBOP/5;FBRV/0]',
  facebookAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/477.0.0.49.82;]',
  messengerIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/470.0.0.40.109;FBBV/628711218;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBCR/;FBID/phone;FBLC/zh_TW;FBOP/5]',
  messengerAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/470.0.0.17.109;]',
  instagramIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 345.0.4.22.98 (iPhone15,2; iOS 17_5; zh_TW; zh-Hant; scale=3.00; 1179x2556; 634108168)',
  instagramAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 Instagram 345.0.0.48.95 Android (34/14; 420dpi; 1080x2400; Google/google; Pixel 8; shiba; shiba; zh_TW; 634108168)',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/127.0.6533.107 Mobile/15E148 Safari/604.1',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/127.0.2651.86',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  lookalike: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Online/2.0 Pipeline/1.3 MyInstagramTool/2',
}
const PID = 'p_0123456789abcdef0123'
const memStore = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}
const fakePage = ({ search = '', session = memStore() } = {}) => ({ session, origin: () => 'https://web.myasn.app', pathname: () => '/', search: () => search, hash: () => '' })
const gate = (props = {}) => mountComponent(AsnWebLoginGate, { start: async () => {}, ...props })
const buttons = m => m.findAll('button').map(b => b.textContent.trim())

test('#7380 認得 LINE、Facebook、Messenger、Instagram 的 App 內建瀏覽器；一般瀏覽器與長得像的字樣都不算', () => {
  const want = { lineIos: 'line', lineAndroid: 'line', facebookIos: 'facebook', facebookAndroid: 'facebook', messengerIos: 'messenger', messengerAndroid: 'messenger', instagramIos: 'instagram', instagramAndroid: 'instagram' }
  for (const [k, key] of Object.entries(want)) assert.equal(inAppOf(UA[k])?.key, key, k)
  for (const k of ['safariIos', 'chromeIos', 'chromeAndroid', 'samsung', 'firefox', 'edge', 'macSafari', 'lookalike']) assert.equal(inAppOf(UA[k]), null, k)
  assert.equal(inAppOf(undefined), null)
  assert.equal(inAppOf(''), null)
})

test('#7380 一般瀏覽器照舊是 Google、GitHub 兩顆，沒有換瀏覽器的說明', () => {
  for (const k of ['safariIos', 'chromeAndroid', 'firefox', 'edge']) {
    const m = gate({ inApp: inAppView({ ua: UA[k], page: fakePage() }) })
    try {
      assert.deepEqual(buttons(m), ['用 Google 登入', '用 GitHub 登入'], k)
      assertNoEl(m, '.login-in-app', k)
    } finally { m.unmount() }
  }
})

test('#7380 LINE 裡打開：寫明不能用 Google 登入、沒有 Google 鈕、GitHub 照舊，第一顆是「改用 Safari 或 Chrome 打開」，按了帶 openExternalBrowser=1 與網址指定的對話', async () => {
  const left = []
  const page = fakePage({ session: memStore({ [CHAT_LINK_KEY]: PID }) })
  const m = gate({ inApp: inAppView({ ua: UA.lineIos, page }), leave: url => left.push(url) })
  try {
    assert.equal(m.find('.login-in-app').textContent.trim(), 'LINE 裡的瀏覽器不能用 Google 登入。')
    assert.deepEqual(buttons(m), ['改用 Safari 或 Chrome 打開', '用 GitHub 登入'])
    assertNoEl(m, '.login-copy', '還沒試過換瀏覽器，不先給複製網址')
    await m.trigger(m.findByText('改用 Safari 或 Chrome 打開'), 'click')
    assert.equal(left.length, 1)
    const url = new URL(left[0])
    assert.equal(url.origin + url.pathname, 'https://web.myasn.app/')
    assert.equal(url.searchParams.get('openExternalBrowser'), '1')
    assert.equal(url.searchParams.get('chat'), PID)
  } finally { m.unmount() }
})

test('#7380 換過去之後網址列拿掉 openExternalBrowser，其他參數照留，並記下試過換瀏覽器', () => {
  const urls = [], storage = memStore()
  assert.equal(takeOpenedOutside({ search: '?x=1&openExternalBrowser=1', storage, replace: u => urls.push(u) }), true)
  assert.deepEqual(urls, ['?x=1'])
  assert.equal(storage.getItem(OPENED_OUTSIDE_KEY), '1')
  assert.equal(takeOpenedOutside({ search: '?x=1', storage: memStore(), replace: () => assert.fail('沒有參數就不動網址列') }), false)
  assert.equal(withoutOutsideParam('?openExternalBrowser=1'), '')
  const boot = fs.readFileSync(new URL('../../ui/lib/web/web-boot.mjs', import.meta.url), 'utf8')
  assert.match(boot, /takeOpenedOutside\(\{ search: page\.search\(\)/, '網頁一打開就要收掉這個參數')
})

test('#7380 LINE 沒換出去（帶著參數又回到 LINE 裡）：改給網址與「複製網址」，網址不帶 openExternalBrowser、帶網址指定的對話', async () => {
  const session = memStore({ [CHAT_LINK_KEY]: PID })
  takeOpenedOutside({ search: '?openExternalBrowser=1', storage: session, replace: () => {} })
  const copied = []
  const m = gate({ inApp: inAppView({ ua: UA.lineAndroid, page: fakePage({ session }) }), copy: async t => { copied.push(t) } })
  try {
    assert.equal(m.find('.login-in-app-hint').textContent.trim(), STAYED_HINT)
    assert.deepEqual(buttons(m), ['複製網址', '用 GitHub 登入'])
    assert.equal(m.find('.login-url').textContent.trim(), `https://web.myasn.app/?chat=${PID}`)
    await m.trigger(m.findByText('複製網址'), 'click')
    await m.nextTick()
    assert.deepEqual(copied, [`https://web.myasn.app/?chat=${PID}`])
    assert.ok(m.findByText('已複製'), '複製好要改寫「已複製」')
  } finally { m.unmount() }
})

test('#7380 Facebook、Messenger、Instagram 裡打開：寫明不能用 Google 登入，給網址與「複製網址」，複製失敗要說', async () => {
  for (const [k, name] of [['facebookIos', 'Facebook'], ['messengerAndroid', 'Messenger'], ['instagramIos', 'Instagram']]) {
    const m = gate({ inApp: inAppView({ ua: UA[k], page: fakePage() }), copy: async () => { throw new Error('denied') } })
    try {
      assert.equal(m.find('.login-in-app').textContent.trim(), `${name} 裡的瀏覽器不能用 Google 登入。`)
      assert.equal(m.find('.login-in-app-hint').textContent.trim(), COPY_URL_HINT)
      assert.deepEqual(buttons(m), ['複製網址', '用 GitHub 登入'], k)
      assert.equal(m.find('.login-url').textContent.trim(), 'https://web.myasn.app/')
      const info = console.info
      console.info = () => {}
      try { await m.trigger(m.findByText('複製網址'), 'click'); await m.nextTick() } finally { console.info = info }
      assert.ok(m.findByText(COPY_FAILED_TEXT, '.asn-status'), '複製失敗要寫出來')
    } finally { m.unmount() }
  }
})
