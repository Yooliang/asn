import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { SAME_PRESS_MS, createSamePress, sendLaunch, sendPartnerOp } from '../../ui/lib/core/client-id.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { transportsFor } from '../../ui/shells/transports.mjs'
import { FAIL_PREFIX, buildLaunchRequest, launchErrorText, launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { OFFLINE_TEXT, plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { foregroundOnlyProfile, remoteModelRows } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { pendingFriend, withLaunchId } from '../../ui/lib/partner/partner.mjs'
import { withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SHELLS = Object.entries({ desktop: capsDesktop, phone: capsAndroid, web: capsWeb })
const DOWN = new Error('launch 連線失敗：Failed to fetch')
const REFUSED = new Error('launch HTTP 409 name_taken')

function fakeHost(t, answers) {
  const orig = host, sent = []
  setHost({ available: true, hasEvent: false, window: null, invoke: async (cmd, args) => {
    sent.push(args.body)
    const a = answers.length ? answers.shift() : { id: `n${sent.length}` }
    if (a instanceof Error) throw a
    return a
  } })
  t.after(() => setHost(orig))
  return sent
}
const ids = sent => sent.map(b => b.client_id)
const quiet = p => p.catch(e => e)

test('#8491 電腦、手機、網頁：開夥伴與視窗操作沒收到回應，照樣再按帶同一個編號；收到了、改了內容就換新的', async t => {
  for (const [kind, caps] of SHELLS) {
    for (const [send, body, changed] of [
      [b => sendLaunch(b, transportsFor(caps).launch.launch), { node: 'n1', name: `甲-${kind}`, cwd: 'C:/x', first_message: '看信' }, { first_message: '改一句' }],
      [b => sendPartnerOp(b, transportsFor(caps).partnerOps.partnerOp), { node: 'n1', partner_id: `p-${kind}`, op: 'handover' }, { note: '接著做' }],
    ]) {
      const sent = fakeHost(t, [DOWN, DOWN, DOWN, REFUSED, { id: 'a' }, { id: 'b' }])
      for (const b of [body, body, { ...body, ...changed }, body, body, body]) await quiet(send(b))
      const [a1, a2, b1, a3, a4, next] = ids(sent)
      assert.match(a1, UUID, kind)
      assert.deepEqual([a2, a3, a4], [a1, a1, a1], kind)
      assert.equal(new Set([a1, b1, next]).size, 3, kind)
      assert.deepEqual(sent[0], { ...body, client_id: a1 })
    }
  }
})

test('#8491 同一位夥伴別的操作成功過，之前斷掉的那次就不再接回；別位夥伴的不受影響', async t => {
  const api = transportsFor(capsWeb).partnerOps
  const sent = fakeHost(t, [DOWN, DOWN, { id: 'woke' }])
  const op = (partner_id, o) => quiet(sendPartnerOp({ node: 'n1', partner_id, op: o }, api.partnerOp))
  await op('p-1', 'close'); await op('p-2', 'close'); await op('p-1', 'resume'); await op('p-1', 'close'); await op('p-2', 'close')
  const [one, two, , one2, two2] = ids(sent)
  assert.notEqual(one2, one)
  assert.equal(two2, two)
})

test('#8491 看詳情不帶編號，每次都問新的', async t => {
  const sent = fakeHost(t, [DOWN])
  for (let i = 0; i < 2; i++) await quiet(sendPartnerOp({ node: 'n1', partner_id: 'p-9', op: 'info' }, transportsFor(capsAndroid).partnerOps.partnerOp))
  assert.deepEqual(ids(sent), [undefined, undefined])
})

test('#8491 隔十分鐘以上才再按，算新的一次', async () => {
  let clock = 0, n = 0
  const press = createSamePress({ newId: () => `id${++n}`, now: () => clock })
  const seen = []
  const go = () => press('甲', { a: 1 }, async b => { seen.push(b.client_id) })
  await go(); clock += SAME_PRESS_MS - 1; await go(); clock += SAME_PRESS_MS - 1; await go(); clock += SAME_PRESS_MS; await go()
  assert.deepEqual(seen, ['id1', 'id1', 'id1', 'id2'])
})

test('#8491 時鐘往回撥一小時再按，算新的一次，不會一直接回撥時鐘前那次', async () => {
  let clock = 5 * SAME_PRESS_MS, n = 0
  const press = createSamePress({ newId: () => `id${++n}`, now: () => clock })
  const seen = []
  const go = () => press('甲', { a: 1 }, async b => { seen.push(b.client_id) })
  await go(); clock -= 60 * 60 * 1000; await go(); await go()
  assert.deepEqual(seen, ['id1', 'id2', 'id2'])
})

function page(name) {
  const src = jsSource('ui/pages/list/ads-terms.mjs')
  const part = head => { const at = src.indexOf(head); assert.ok(at > 0, head); return src.slice(at, src.indexOf('\n}\n', at) + 2).replace('export ', '') }
  const launcher = { profiles: [{ id: 'claude', engine: 'claude' }], cwd_allow: ['C:/x'] }
  const partnerDlg = { open: true, node: 'pc', name, cwd: 'C:/x', firstMessage: '看信', profile: 'claude', deviceLabel: '工作機', piModel: '', progress: null, error: '' }
  const followed = []
  const known = {
    partnerDlg, launchErrorText, plainMessage, FAIL_PREFIX, launchProgressView, withLaunchId, withReached, pendingFriend, foregroundOnlyProfile,
    sendLaunch, launchApi: transportsFor(capsWeb).launch, remoteLaunchRequest: buildLaunchRequest, info: { node: 'me' }, MODEL_CATALOG: [], core: { friends: new Map() },
    partnerCanRun: { value: true }, dlgAuto: { value: { run: 'term' } }, dlgRow: { value: remoteModelRows(launcher)[0] }, dlgRemoteLauncher: { value: launcher },
    launchModelPick: { value: '' }, partnerInTermService: { value: false }, launchPending: { value: [] }, launchTrack: { value: [] }, followPartnerLaunch: x => followed.push(x.id),
  }
  const submit = new Function('known', `with (known) { let paintSeq = 0; ${part('function showPartnerProgress(')}\n${part('export async function submitPartnerDlg(')}; return submitPartnerDlg }`)(known)
  return { submit, partnerDlg, known, followed }
}

test('#8491 開新夥伴的框：斷線留在框裡，填過的都在；原樣再按就接著看進度，名單上只有一列', async t => {
  const p = page('小幫手')
  const sent = fakeHost(t, [DOWN, { id: 'L1' }])
  await p.submit()
  assert.deepEqual([p.partnerDlg.error, p.partnerDlg.progress, p.known.launchPending.value.length], [OFFLINE_TEXT, null, 0])
  await p.submit()
  assert.match(sent[0].client_id, UUID)
  assert.equal(sent[1].client_id, sent[0].client_id)
  assert.deepEqual([p.partnerDlg.error, p.partnerDlg.progress.id, p.partnerDlg.progress.vphase], ['', 'L1', 'sending'])
  assert.deepEqual([p.known.launchPending.value.length, p.known.launchTrack.value.length, p.followed], [1, 1, ['L1']])
})

test('#8491 視窗操作沒成功後按「重試」：同一個編號，接著查原本那一筆', async t => {
  const sent = fakeHost(t, [DOWN, { id: 'op1' }, { ops: [{ id: 'op1', op: 'close', status: 'ok' }] }])
  const friend = { id: 'f', node: 'n1', agent: '阿德', nick: '阿德', engine: 'claude', partnerId: 'p_0123456789abcdef0123', status: 'online' }
  const run = () => runPartnerOp(transportsFor(capsWeb).partnerOps, friend, 'close', {}, { sleep: async () => {} })
  assert.equal((await run()).text, `沒有成功：${OFFLINE_TEXT}`)
  assert.equal((await run()).phase, 'done')
  assert.match(sent[0].client_id, UUID)
  assert.equal(sent[1].client_id, sent[0].client_id)
})
