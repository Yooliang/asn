import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { AsnWebSessions } from '../../ui/parts/web-sessions.mjs'
import { AsnWebPinSet } from '../../ui/parts/web-pin-set.mjs'

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }
const typeIn = async (env, i, v) => { const el = env.document.querySelectorAll('.wp-box input')[i]; el.value = v; el.dispatchEvent(new env.document.defaultView.Event('input', { bubbles: true })); await settle() }

test('#7891 設備頁：後台打開才有「網頁的 PIN」，沒打開就沒有這一段', async () => {
  for (const [raw, count] of [[{ sessions: [], pin: true }, 1], [{ sessions: [] }, 0]]) {
    const env = mountComponent(AsnWebSessions, { api: { list: async () => raw } })
    try { await settle(); assert.equal(env.document.querySelectorAll('.wp-box').length, count) } finally { env.unmount() }
  }
})

test('#7891 電腦與手機兩格、網頁三格；填滿才能存，存好收起來', async () => {
  for (const needOld of [false, true]) {
    const asked = [], env = mountComponent(AsnWebPinSet, { needOld, api: { setPin: async (...a) => { asked.push(a); return { ok: true } } } })
    try {
      env.document.querySelector('.wp-start').click(); await settle()
      const n = env.document.querySelectorAll('.wp-box input').length; assert.equal(n, needOld ? 3 : 2)
      assert.equal(env.document.querySelector('.wp-save').disabled, true)
      if (needOld) await typeIn(env, 0, '111112')
      await typeIn(env, n - 2, '48x2913'); assert.equal(env.document.querySelectorAll('.wp-box input')[n - 2].value, '482913')
      await typeIn(env, n - 1, '482913'); env.document.querySelector('.wp-save').click(); await settle()
      assert.deepEqual(asked.map(a => a.slice(0, 2)), [['482913', needOld ? '111112' : null]]); assertNoEl(env.document, '.wp-save'); assert.match(env.document.body.textContent, /要用新的 PIN 打開/)
    } finally { env.unmount() }
  }
})
