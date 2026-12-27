import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startLiff } from '../../ui/lib/liff/liff-entry.mjs'
import { LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { STATUS_TEXT } from '../../ui/lib/core/ui-kit.mjs'

const fakeView = () => { const shown = []; return { shown, show: s => shown.push(s) } }
const pending = () => { let done; const p = new Promise(r => { done = r }); return { boot: () => p, done } }

test('#4409 入口：身分確定前只顯示載入，不先閃別的', async () => {
  const login = pending()
  const view = fakeView()
  const entry = startLiff({ login, view })
  await Promise.resolve()
  assert.deepEqual(view.shown, [{ phase: 'loading', text: STATUS_TEXT.loading }])
  login.done({ ok: true })
  assert.equal(await entry.done, 'ready')
  assert.deepEqual(view.shown.at(-1), { phase: 'ready', text: '' })
})

test('#4409 入口：換不到憑證就顯示無法使用的白話；轉去 LINE 登入時停在載入', async () => {
  for (const reason of ['unusable', 'busy', 'offline', 'noToken']) {
    const view = fakeView()
    assert.equal(await startLiff({ login: { boot: async () => ({ ok: false, reason }) }, view }).done, 'unusable')
    assert.deepEqual(view.shown.at(-1), { phase: 'unusable', text: LIFF_TEXT[reason], ...(['busy', 'offline'].includes(reason) ? { retry: true } : {}) })
  }
  const view = fakeView()
  assert.equal(await startLiff({ login: { boot: async () => ({ ok: false, reason: 'redirecting' }) }, view }).done, 'loading')
  assert.deepEqual(view.shown, [{ phase: 'loading', text: STATUS_TEXT.loading }])
})

test('#4409 入口：之後宣告無法使用就換成無法使用，不再跳回載入或可用；沒認得的原因用通用白話', async () => {
  const login = pending()
  const view = fakeView()
  const entry = startLiff({ login, view })
  assert.equal(entry.unusable('not-a-reason'), 'unusable')
  login.done({ ok: true })
  assert.equal(await entry.done, 'unusable')
  assert.equal(entry.unusable('busy'), 'unusable')
  assert.deepEqual(view.shown.map(s => s.phase), ['loading', 'unusable'])
  assert.equal(view.shown.at(-1).text, LIFF_TEXT.unusable)
})

test('#4409 入口：開機丟例外就顯示無法使用的白話並記下原因，不停在讀取中', async () => {
  const view = fakeView()
  const logs = []
  const entry = startLiff({ login: { boot: async () => { throw new Error('storage disabled') } }, view, log: (...a) => logs.push(a.join(' ')) })
  assert.equal(await entry.done, 'unusable')
  assert.deepEqual(view.shown.at(-1), { phase: 'unusable', text: LIFF_TEXT.unusable })
  assert.match(logs.join('\n'), /storage disabled/)
})
