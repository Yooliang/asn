import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnPeerBlocked, AsnPeerFingerprint, AsnPeerVerify } from '../../ui/parts/known-peers.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'

const TEXTS = { cancel: '取消選擇', noneOption: '都不一樣', confirmButton: '確認指紋', fpLabel: '指紋' }
const verify = () => scopeToBody(mountComponent(AsnPeerVerify, { vp: { cur: { node: 'Q' }, busy: false, error: '', sheet: true, ch: { options: ['a', 'b', 'c', 'd'] } }, title: '確認這台', body: '四選一', texts: TEXTS }))

test('#2105 手機指紋確認的浮層：每顆按鈕都是共用按鈕、都是次要鈕，沒有 m-btn 與裸按鈕', async () => {
  const b = verify()
  try {
    await b.nextTick()
    assert.equal(b.findAll('.m-btn').length, 0)
    assert.equal(b.findAll('button:not(.asn-btn)').length, 0)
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
