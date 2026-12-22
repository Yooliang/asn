import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { mountWebLogin } from '../../ui/pages/list/web-login-mount.mjs'
import { assertNoEl } from '../helpers/render.mjs'

const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
const rule = css.match(/(#app\[v-cloak\]~\.boot-fail)\{[^}]*animation:boot-fail-show/)
const HINT_SELECTOR = rule?.[1]
const PAGE = '<div id="app" class="win" v-cloak></div><div class="boot-fail" role="alert">畫面載入失敗，請重開 ASN</div>'

async function openLoginPage() {
  const doc = new Window({ url: 'http://localhost/' }).document
  doc.body.innerHTML = PAGE
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true })
  const mounted = []
  const vue = { createApp: () => ({ mount: el => mounted.push(el.id) }), h: () => null }
  const auth = { status: async () => ({ notice: '', failure: '' }), login: async () => {} }
  try {
    const app = await mountWebLogin({ vue, auth })
    return { doc, mounted, app }
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else delete globalThis.document
  }
}

test('#5938 網頁版沒登入：登入卡片掛在 #web-login，主畫面 #app 藏起來', async () => {
  const { doc, mounted, app } = await openLoginPage()
  assert.ok(app)
  assert.deepEqual(mounted, ['web-login'])
  assert.equal(doc.getElementById('app').style.display, 'none')
})

test('#5938 網頁版沒登入：#app 不再帶 v-cloak，「畫面載入失敗，請重開 ASN」那條樣式規則選不到提示', async () => {
  assert.ok(HINT_SELECTOR, '要有靠 v-cloak 顯示提示的那條樣式規則')
  const before = new Window({ url: 'http://localhost/' }).document
  before.body.innerHTML = PAGE
  assert.ok(before.querySelector(HINT_SELECTOR), '還沒進登入時，樣式規則選得到提示（沒掛上主畫面就該出提示）')
  const { doc } = await openLoginPage()
  assert.equal(doc.getElementById('app').hasAttribute('v-cloak'), false)
  assertNoEl(doc, HINT_SELECTOR, '登入卡片已掛上：15 秒後不能再蓋上載入失敗')
})

test('#5938 登入卡片已經掛上時再呼叫一次：不重複掛', async () => {
  const doc = new Window({ url: 'http://localhost/' }).document
  doc.body.innerHTML = `${PAGE}<div id="web-login"></div>`
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true })
  try {
    assert.equal(await mountWebLogin({ vue: { createApp: () => assert.fail('不該再掛'), h: () => null }, auth: { status: async () => ({}) } }), null)
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else delete globalThis.document
  }
})
