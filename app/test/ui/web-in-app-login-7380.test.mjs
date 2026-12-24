import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inAppBrowser, loginOutside, withoutOutsideParam } from '../../ui/lib/web/in-app-browser.mjs'
import { CHAT_LINK_KEY } from '../../ui/lib/web/web-chat-link.mjs'
import { AsnWebLoginGate } from '../../ui/parts/web-login-gate.mjs'
import { mountComponent } from '../helpers/render.mjs'

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36'
const LINE = `${IOS} Safari Line/15.12.0`
const IN_APP = {
  [LINE]: 'LINE',
  [`${ANDROID} Line/15.12.0/IAB`]: 'LINE',
  [`${IOS} Mobile/22F76 [FBAN/FBIOS;FBAV/520.0;FBBV/1]`]: 'Facebook',
  [`${ANDROID} [FB_IAB/FB4A;FBAV/520.0;]`]: 'Facebook',
  [`${IOS} Mobile/22F76 [FBAN/MessengerForiOS;FBAV/520.0]`]: 'Messenger',
  [`${ANDROID} [FB_IAB/Orca-Android;FBAV/520.0;]`]: 'Messenger',
  [`${IOS} Mobile/22F76 Instagram 390.0.0.0 (iPhone17,1; iOS 18_5)`]: 'Instagram',
  [ANDROID]: '',
}
const REAL = [
  `${IOS} Version/18.5 Mobile/15E148 Safari/604.1`,
  `${IOS} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`,
  `${IOS} FxiOS/140.0 Mobile/15E148 Safari/605.1.15`,
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
]

const pageOf = ({ search = '', chat = '' } = {}) => {
  const gone = []
  return { gone, session: { getItem: k => (k === CHAT_LINK_KEY && chat ? chat : null) }, origin: () => 'https://web.example', search: () => search, assign: url => gone.push(url) }
}

test('#7380 認得 App 裡的瀏覽器；Safari、Chrome、Firefox、Edge 不受影響', () => {
  for (const [ua, host] of Object.entries(IN_APP)) assert.deepEqual(inAppBrowser(ua), { host }, ua)
  for (const ua of [...REAL, '', undefined]) assert.equal(inAppBrowser(ua), null, String(ua))
})

test('#7380 LINE：一顆鈕改用手機的瀏覽器打開，網址指定的對話跟著帶過去', () => {
  const page = pageOf({ chat: 'g0123456789ab' })
  const out = loginOutside({ ua: LINE, page })
  assert.match(out.text, /^LINE /)
  out.open()
  assert.deepEqual(page.gone, ['https://web.example/?chat=g0123456789ab&openExternalBrowser=1'])
})

test('#7380 LINE 沒有換出去（網址已經帶著參數還在 LINE 裡）、其他 App：改給複製網址，複製的網址不帶那個參數', () => {
  for (const [ua, search] of [[LINE, '?openExternalBrowser=1'], [Object.keys(IN_APP)[2], ''], [ANDROID, '']]) {
    const out = loginOutside({ ua, page: pageOf({ search, chat: 'g0123456789ab' }) })
    assert.equal(out.open, null, ua)
    assert.equal(out.url, 'https://web.example/?chat=g0123456789ab')
  }
  assert.equal(loginOutside({ ua: REAL[0], page: pageOf() }), null)
})

test('#7380 換到手機的瀏覽器之後，網址列拿掉那個參數，其他留著', () => {
  assert.equal(withoutOutsideParam('?openExternalBrowser=1'), '')
  assert.equal(withoutOutsideParam('?state=s1&openExternalBrowser=1&code=c2'), '?state=s1&code=c2')
})

const gate = outside => mountComponent(AsnWebLoginGate, { start: async () => {}, outside })
const buttons = env => [...env.document.querySelectorAll('button')].map(b => b.textContent.trim())

test('#7380 登入頁：在 LINE 裡沒有 Google 那顆，第一顆是換瀏覽器；一般瀏覽器照舊兩顆', () => {
  const inLine = gate(loginOutside({ ua: LINE, page: pageOf() }))
  try { assert.deepEqual(buttons(inLine), ['改用 Safari 或 Chrome 打開', '用 GitHub 登入']) } finally { inLine.unmount() }
  const other = gate(loginOutside({ ua: ANDROID, page: pageOf() }))
  try {
    assert.deepEqual(buttons(other), ['複製網址', '用 GitHub 登入'])
    assert.ok(other.document.body.textContent.includes('https://web.example/'))
  } finally { other.unmount() }
  const normal = gate(null)
  try { assert.deepEqual(buttons(normal), ['用 Google 登入', '用 GitHub 登入']) } finally { normal.unmount() }
})
