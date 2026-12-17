import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnPeerBlocked, AsnPeerFingerprint, AsnPeerVerify } from '../../ui/parts/known-peers.mjs'
import { mountComponent } from '../helpers/render.mjs'

const TEXTS = { methodBody: '說明', scanButton: '用相機掃', scanFallback: '改用選的', cancel: '取消選擇', noneOption: '都不一樣', confirmButton: '確認指紋', fpLabel: '指紋' }
const SHOW = { wait: '等', waitNote: '等說明', cancel: '取消顯示', shown: '已顯示', noReplyHead: '沒回應', noReplyBody: '再試', retry: '重試一次', pcCancelled: '取消了', old: '太舊', ok: '知道了' }
const verify = (vp, fs) => mountComponent(AsnPeerVerify, { vp: { cur: { node: 'Q' }, busy: false, error: '', ch: { options: ['a', 'b', 'c', 'd'] }, ...vp }, fs: { phase: 'idle', note: '', ...fs }, title: '確認這台', body: '四選一', texts: TEXTS, showTexts: SHOW })
const tags = (m, sel = 'button') => m.findAll(sel).map(b => b.className)

test('#2105 手機指紋確認的浮層：每顆按鈕都是共用按鈕，沒有 m-btn 與裸按鈕', async () => {
  for (const [vp, fs] of [[{ method: true, sheet: false }, { phase: 'idle' }], [{ method: true, sheet: false }, { phase: 'wait' }], [{ method: true, sheet: false }, { phase: 'shown' }], [{ method: true, sheet: false }, { phase: 'noreply' }], [{ method: true, sheet: false }, { phase: 'old' }], [{ method: false, sheet: true }, { phase: 'idle' }]]) {
    const m = verify(vp, fs)
    try {
      await m.nextTick()
      assert.ok(m.findAll('button').length > 0, `${fs.phase} 有按鈕`)
      assert.equal(m.findAll('.m-btn').length, 0, `${fs.phase} 不再有 m-btn`)
      assert.equal(m.findAll('button:not(.asn-btn)').length, 0, `${fs.phase} 沒有裸按鈕`)
    } finally { m.unmount() }
  }
})

test('#2105 手機指紋確認：掃描是主要鈕、取消與改用選的是次要鈕；四選一都是次要鈕', async () => {
  const a = verify({ method: true, sheet: false }, { phase: 'idle' })
  try {
    await a.nextTick()
    assert.ok(a.findByText('用相機掃').classList.contains('lv-primary'))
    assert.ok(a.findByText('改用選的').classList.contains('lv-secondary'))
    assert.ok(a.findByText('取消選擇').classList.contains('lv-secondary'))
  } finally { a.unmount() }
  const b = verify({ method: false, sheet: true }, { phase: 'idle' })
  try {
    await b.nextTick()
    for (const l of ['a', 'b', 'c', 'd', '都不一樣', '取消選擇']) assert.ok(b.findByText(l).classList.contains('lv-secondary'), l)
  } finally { b.unmount() }
})

test('#2105 手機被擋下：重新認這台與確認中的確定是危險鈕、取消在左；指紋列的確認鈕是共用按鈕', async () => {
  const idle = mountComponent(AsnPeerBlocked, { layout: 'stack', notice: '擋下', reaccept: '重新認這台', cancel: '取消', yes: '確定' })
  try {
    await idle.nextTick()
    const b = idle.findByText('重新認這台')
    assert.ok(b.classList.contains('asn-btn') && b.classList.contains('st-danger'))
    assert.equal(idle.findAll('.m-btn').length, 0)
  } finally { idle.unmount() }
  const ask = mountComponent(AsnPeerBlocked, { layout: 'stack', notice: '擋下', reaccept: '重新認這台', confirming: true, confirmText: '確定嗎', cancel: '取消', yes: '確定' })
  try {
    await ask.nextTick()
    const no = ask.findByText('取消'), yes = ask.findByText('確定')
    assert.ok(no.classList.contains('lv-secondary') && yes.classList.contains('st-danger'))
    assert.ok(no.compareDocumentPosition(yes) & 4, '取消在左、確定在右')
  } finally { ask.unmount() }
  const fp = mountComponent(AsnPeerFingerprint, { known: { node: 'Q', confirmed: false, name: '甲' }, caps: { biometric: true }, texts: TEXTS })
  try {
    await fp.nextTick()
    const c = fp.findByText('確認指紋')
    assert.ok(c.classList.contains('asn-btn'))
    assert.equal(fp.findAll('.m-btn').length, 0)
  } finally { fp.unmount() }
})
