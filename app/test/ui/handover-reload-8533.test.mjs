import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { transportsFor } from '../../ui/shells/transports.mjs'
import { createOpRunner, runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OPS_GOING_KEY, createOpShare } from '../../ui/lib/partner/op-share.mjs'
import { HANDOVER_GIVE_UP_MS } from '../../ui/lib/partner/partner-ops.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'

const SHELLS = Object.entries({ desktop: capsDesktop, phone: capsAndroid, web: capsWeb })
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 1)) }
const who = (name, node = 'H') => ({ id: `${node}:${name}`, node, partnerId: `p-${name}`, agent: name, nick: name, status: 'online', engine: 'claude', device: '設備' })
const hang = () => new Promise(() => {})
const realHost = host

function memory() {
  const m = new Map()
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), raw: () => m.get(OPS_GOING_KEY) ?? null }
}

function backend(t) {
  const b = { ops: [], sent: [], pages: [], t: 1_000_000 }
  setHost({ available: true, hasEvent: false, window: null, invoke: async (_cmd, args) => {
    if (Array.isArray(args?.ids)) return { ops: b.ops.filter(o => args.ids.includes(o.id)).map(o => ({ ...o })) }
    const body = args.body
    b.sent.push(body.op)
    if (b.ops.some(o => o.partner_id === body.partner_id && (o.status === 'claimed' || o.status === 'taken'))) throw new Error('partner_op HTTP 409 busy')
    const row = { id: `op${b.ops.length + 1}`, op: body.op, partner_id: body.partner_id, status: 'claimed' }
    b.ops.push(row)
    return { id: row.id }
  } })
  t.after(() => { for (const p of b.pages) p.gone = true; for (const o of b.ops) if (o.status !== 'ok' && o.status !== 'failed') o.status = 'ok'; setHost(realHost) })
  b.handing = () => Object.assign(b.ops[0], { status: 'taken', detail: 'stage:handoff' })
  b.finish = () => { for (const o of b.ops) if (o.status === 'claimed' || o.status === 'taken') o.status = 'ok' }
  return b
}

function page(b, caps, storage) {
  const now = () => b.t, sleep = async ms => { b.t += ms; await tick(1) }
  const real = transportsFor(caps).partnerOps
  const p = { gone: false, state: { runs: {} } }
  b.pages.push(p)
  const api = { partnerOp: body => (p.gone ? hang() : real.partnerOp(body)), partnerOps: ids => (p.gone ? hang() : real.partnerOps(ids)) }
  const share = createOpShare({ persist: true, storage, now, sleep })
  p.runner = createOpRunner({
    api, state: p.state, flights: new Map(), share, failInBar: () => true, setTimer: () => 1, clearTimer: () => {}, now,
    run: (a, f, op, i, h) => runPartnerOp(a, f, op, i, { ...h, now, sleep, pollMs: 1 }),
  })
  p.text = f => p.state.runs[f.id]?.view.text ?? ''
  p.reload = () => { p.gone = true; return page(b, caps, storage) }
  return p
}

test('#8533 電腦、手機、網頁：換班到第 1／3 步時重新整理或重開，打開就看到原本的進度；再按接回同一次，不另外送、不建議關掉視窗', async t => {
  for (const [kind, caps] of SHELLS) {
    const b = backend(t), disk = memory(), f = who(`小文${kind}`)
    const first = page(b, caps, disk)
    void first.runner.start(f, 'handover', {})
    await tick()
    b.handing()
    await tick()
    assert.match(first.text(f), /第 1／3 步/, kind)
    const again = first.reload()
    again.runner.resume?.([who('別人'), f])
    await tick()
    assert.match(again.text(f), /第 1／3 步/, `${kind}：重開後看得到進度`)
    assert.equal(again.state.handing?.[f.id], true, kind)
    const pressed = again.runner.start(f, 'handover', {})
    await tick()
    assert.deepEqual(b.sent, ['handover'], `${kind}：再按不另外送`)
    assert.doesNotMatch(again.text(f), /關閉視窗/, kind)
    b.finish()
    assert.equal((await pressed).phase, 'done', kind)
    assert.equal(disk.raw(), null, `${kind}：換完就清掉`)
  }
})

test('#8533 換班還在進行，按別的動作被後台擋下：只說等它完成，不建議改按「關閉視窗」', async t => {
  for (const [kind, caps] of SHELLS) {
    const b = backend(t), disk = memory(), f = who(`小武${kind}`)
    const first = page(b, caps, disk)
    void first.runner.start(f, 'handover', {})
    await tick()
    b.handing()
    await tick()
    const again = first.reload()
    again.runner.resume?.([f])
    await tick()
    const v = await again.runner.start(f, 'restart', {})
    assert.equal(v.phase, 'failed', kind)
    assert.match(v.text, /還有一個操作在進行中/, kind)
    assert.doesNotMatch(v.text, /關閉視窗/, kind)
    b.finish()
    await tick()
  }
})

test('#8533 重開時那次早就做完：不顯示舊進度、不另外送，存著的那筆清掉', async t => {
  const b = backend(t), disk = memory(), f = who('小玉')
  const first = page(b, capsWeb, disk)
  void first.runner.start(f, 'handover', {})
  await tick()
  const again = first.reload()
  b.finish()
  again.runner.resume([f])
  await tick()
  assert.equal(again.text(f), '')
  assert.deepEqual(b.sent, ['handover'])
  assert.equal(disk.raw(), null)
})

test('#8533 名單上還沒有那位就先不接，等名單出現再接；只接一次', async t => {
  const b = backend(t), disk = memory(), f = who('小青')
  const first = page(b, capsAndroid, disk)
  void first.runner.start(f, 'handover', {})
  await tick()
  b.handing()
  await tick()
  const again = first.reload()
  again.runner.resume([])
  await tick()
  assert.equal(again.text(f), '')
  again.runner.resume([f])
  again.runner.resume([f])
  await tick()
  assert.match(again.text(f), /第 1／3 步/)
  const asked = b.sent.length
  b.finish()
  await tick()
  assert.equal(b.sent.length, asked)
})

test('#8533 存著的進行中：太舊、時鐘往回撥、沒有編號或格式不對的一律不算', () => {
  const t = 50_000_000
  const disk = memory()
  disk.setItem(OPS_GOING_KEY, JSON.stringify([
    { friendId: 'a', what: 'handover', opId: 'op1', sentAt: t - 60_000 },
    { friendId: 'b', what: 'handover', opId: 'op2', sentAt: t - HANDOVER_GIVE_UP_MS - 1 },
    { friendId: 'c', what: 'handover', opId: 'op3', sentAt: t + 3_600_000 },
    { friendId: 'd', what: 'handover', opId: '', sentAt: t },
    { friendId: 'e', what: 'handover', opId: 'op5', sentAt: 'x' },
    null,
  ]))
  assert.deepEqual(createOpShare({ persist: true, storage: disk, now: () => t }).list().map(e => e.friendId), ['a'])
  disk.setItem(OPS_GOING_KEY, '{壞掉')
  assert.deepEqual(createOpShare({ persist: true, storage: disk, now: () => t }).list(), [])
  disk.setItem(OPS_GOING_KEY, JSON.stringify([{ friendId: 'a', what: 'handover', opId: 'op1', sentAt: t }]))
  assert.deepEqual(createOpShare({ storage: disk, now: () => t }).list(), [], '沒說要存的那份不讀')
})

test('#8533 接線：名單頁的那一份存在本機、名單一變就接回；鍵登記在允許清單', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('lib/partner/op-share.mjs'), /^export const opShare = createOpShare\(\{ persist: true \}\)$/m)
  assert.match(read('pages/list/buddy-menu.mjs'), /^watch\(friends, \(\) => opRunner\.resume\(friends\.value\), \{ immediate: true \}\)$/m)
  assert.ok(LOCAL_KEYS.includes(OPS_GOING_KEY))
})

test('#8533 冒煙：前一個情境留下的進行中，下一個情境開頁前清掉；後台沒設操作的情境，底部列不會變成夥伴操作', async t => {
  const b = backend(t), disk = memory(), f = who('小藍')
  const first = page(b, capsDesktop, disk)
  void first.runner.start(f, 'handover', {})
  await tick()
  b.handing()
  await tick()
  assert.notEqual(disk.raw(), null)
  first.gone = true
  const clears = injectSource(tableFor({ name: 'next', page: 'pages/list/list.html', state: { signedIn: true } })).match(/try \{ localStorage\.removeItem\('\w+'\) \} catch \(e\) \{\}/g) ?? []
  new Function('localStorage', clears.join('\n'))(disk)
  setHost({ available: true, hasEvent: false, window: null, invoke: async cmd => { throw `Command ${cmd} not found` } })
  const next = page(b, capsDesktop, disk)
  t.after(() => { next.gone = true })
  next.runner.resume([f])
  await tick()
  next.gone = true
  assert.equal(next.text(f), '')
  assert.deepEqual(next.state.runs, {})
  assert.equal(disk.raw(), null)
  assert.ok(clears.some(c => c.includes(`'${OPS_GOING_KEY}'`)))
})

test('#8533 電腦、手機、網頁：甲換班中、乙另一個操作在關著時做完，重開後顯示甲的進度並接著更新，乙不佔狀態列', async t => {
  for (const [kind, caps] of SHELLS) {
    const b = backend(t), disk = memory(), a = who(`甲${kind}`), z = who(`乙${kind}`)
    const first = page(b, caps, disk)
    void first.runner.start(a, 'handover', {})
    await tick()
    b.handing()
    await tick()
    void first.runner.start(z, 'restart', {})
    await tick()
    const again = first.reload()
    b.ops[1].status = 'ok'
    again.runner.resume([a, z])
    await tick()
    assert.match(again.text(a), /第 1／3 步/, `${kind}：重開後看得到甲的進度`)
    assert.equal(again.text(z), '', kind)
    b.ops[0].detail = 'stage:closing'
    await tick()
    assert.match(again.text(a), /第 2／3 步/, `${kind}：甲的進度接著更新`)
    assert.deepEqual(b.sent, ['handover', 'restart'], kind)
    b.finish()
    await tick()
  }
})

test('#8533 電腦、手機、網頁：重開後自己按了丁的操作正在看進度，早就做完或還在做的換班晚一步出現在名單，丁的進度不被清掉也不被搶', async t => {
  for (const [kind, caps] of SHELLS) {
    const b = backend(t), disk = memory(), a = who(`甲${kind}`), c = who(`丙${kind}`), d = who(`丁${kind}`)
    const first = page(b, caps, disk)
    void first.runner.start(a, 'handover', {})
    void first.runner.start(c, 'handover', {})
    await tick()
    const again = first.reload()
    b.ops[0].status = 'ok'
    Object.assign(b.ops[1], { status: 'taken', detail: 'stage:handoff' })
    again.runner.resume([d])
    void again.runner.start(d, 'restart', {})
    await tick()
    const watching = again.text(d)
    assert.notEqual(watching, '', kind)
    again.runner.resume([d, a, c])
    await tick()
    assert.equal(again.text(d), watching, `${kind}：丁的進度還在`)
    assert.equal(again.text(a), '', kind)
    assert.equal(again.text(c), '', kind)
    b.ops[2].status = 'taken'
    await tick()
    assert.match(again.text(d), /正在處理/, `${kind}：丁的進度接著更新`)
    assert.deepEqual(b.sent, ['handover', 'handover', 'restart'], kind)
    b.finish()
    await tick()
  }
})
