import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { TakeoverDialog } from '../../ui/lib/partner/takeover.mjs'

const PID = 'p_0123456789abcdef0123'
const LOOK = { external: true, ok: true, reason: '', pid: 220, sessionId: 'sid-220' }
const UNREAD = '沒讀到原本視窗的權限模式，新的視窗用預設的。請看畫面底部的狀態列，需要的話自己切回去'
const api = run => ({
  authStatus: async () => ({ signed_in: true }),
  launchers: async () => ({ machines: [] }),
  claudeTakeoverQuery: async () => LOOK,
  claudeTakeoverRun: async () => run,
})
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const text = m => m.document.body.querySelector('.dlg')?.textContent ?? ''

async function finish(run) {
  const m = mountComponent(TakeoverDialog, { api: api(run), partnerId: PID, name: '小牧' })
  await settle(m)
  await m.trigger(m.findByText('關掉並接手', 'button', m.document.body), 'click')
  await settle(m)
  return m
}

test('#5230 接手成功但權限模式沒帶過來：完成句底下講白話', async () => {
  const m = await finish({ ok: true, note: UNREAD })
  try {
    assert.ok(text(m).includes('已接手'))
    assert.ok(text(m).includes(UNREAD))
  } finally { m.unmount() }
})

test('#5230 接手成功且沒有備註：不多出一行；備註不是中文就不顯示', async () => {
  for (const run of [{ ok: true, note: '' }, { ok: true }, { ok: true, note: 'mode unread' }]) {
    const m = await finish(run)
    try {
      assert.ok(text(m).includes('已接手'))
      assert.ok(!text(m).includes('mode unread') && !text(m).includes('權限模式'))
    } finally { m.unmount() }
  }
})

const fails = m => [...m.document.body.querySelectorAll('.dlg [role="status"]')].filter(e => /fail/.test(e.className))

test('#5230 確認階段與已接手階段都不多出失敗狀態列', async () => {
  const m = mountComponent(TakeoverDialog, { api: api({ ok: true, note: '' }), partnerId: PID, name: '小牧' })
  try {
    await settle(m)
    assert.ok(text(m).includes('關掉並接手'))
    assert.equal(fails(m).length, 0)
    await m.trigger(m.findByText('關掉並接手', 'button', m.document.body), 'click')
    await settle(m)
    assert.ok(text(m).includes('已接手'))
    assert.equal(fails(m).length, 0)
  } finally { m.unmount() }
})

test('#5230 接手成功帶備註時也沒有失敗狀態列', async () => {
  const m = await finish({ ok: true, note: UNREAD })
  try { assert.equal(fails(m).length, 0) } finally { m.unmount() }
})
