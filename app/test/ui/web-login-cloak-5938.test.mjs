import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { mountWebLogin } from '../../ui/pages/list/web-login-mount.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
const rule = css.match(/(#app\[v-cloak\]~\.boot-fail)\{[^}]*animation:boot-fail-show/)
const HINT_SELECTOR = rule?.[1]
const PAGE = '<div id="app" class="win" v-cloak></div><div class="boot-fail" role="alert">畫面載入失敗，請重開 ASN</div>'

async function withLoginPage({ cardFails = false } = {}, check) {
  const env = mountComponent({ render: () => null })
  env.document.body.innerHTML = PAGE
  const vue = cardFails ? { createApp: env.Vue.createApp, h: () => { throw new Error('登入卡片畫面壞了') } } : env.Vue
  const auth = { status: async () => ({ notice: '', failure: '' }), login: async () => {} }
  try {
    const app = await mountWebLogin({ vue, auth })
    await check({ doc: env.document, app })
  } finally {
    env.unmount()
  }
}

test('#5938 網頁版沒登入：登入卡片真的畫在 #web-login，主畫面 #app 藏起來', async () => {
  await withLoginPage({}, ({ doc, app }) => {
    assert.ok(app)
    assert.ok(doc.querySelector('#web-login > *'), '#web-login 裡要有畫出來的登入卡片')
    assert.equal(doc.getElementById('app').style.display, 'none')
  })
})

test('#5938 網頁版沒登入：卡片畫出來後 #app 不再帶 v-cloak，「畫面載入失敗，請重開 ASN」那條樣式規則選不到提示', async () => {
  assert.ok(HINT_SELECTOR, '要有靠 v-cloak 顯示提示的那條樣式規則')
  const before = new Window({ url: 'http://localhost/' }).document
  before.body.innerHTML = PAGE
  assert.ok(before.querySelector(HINT_SELECTOR), '還沒進登入時，樣式規則選得到提示（沒掛上主畫面就該出提示）')
  await withLoginPage({}, ({ doc }) => {
    assert.equal(doc.getElementById('app').hasAttribute('v-cloak'), false)
    assertNoEl(doc, HINT_SELECTOR, '登入卡片已掛上：15 秒後不能再蓋上載入失敗')
  })
})

test('#5938 登入卡片畫不出來（元件出錯，掛載本身不丟錯）：v-cloak 保留、載入失敗提示照樣會出、原因留在 log', async t => {
  const warned = []
  t.mock.method(console, 'error', () => {})
  t.mock.method(console, 'warn', (...a) => { warned.push(a.join(' ')) })
  await withLoginPage({ cardFails: true }, ({ doc }) => {
    assert.equal(doc.getElementById('app').hasAttribute('v-cloak'), true)
    assert.ok(doc.querySelector(HINT_SELECTOR), '卡片沒畫出來，樣式規則仍要選得到提示，不能整片空白')
    assert.ok(warned.some(line => line.includes('[ASN] 登入卡片沒有畫出來')), '要在 log 留下卡片沒畫出來')
  })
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
