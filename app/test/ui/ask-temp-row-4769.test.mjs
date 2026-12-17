import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pendingAskRow } from '../../ui/lib/notice/ask-box.mjs'
import { POLL_MS, WATCH_MS, normalizeList } from '../../ui/lib/notice/perm-ask.mjs'
import { createDeskAskApi, rowAskPicker } from '../../ui/lib/notice/desk-ask-api.mjs'
import { pendingFriend, withLaunchId } from '../../ui/lib/partner/partner.mjs'
import { fakes, flush, remoteRow, start } from '../helpers/desk-ask-rig.mjs'
import { makeHost, setHost, host } from '../../ui/lib/core/host.mjs'
import { mountComponent } from '../helpers/render.mjs'

const LAUNCH_A = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee1'
const LAUNCH_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeee2'
const REQ_A = '11111111-2222-3333-4444-5555555555a1'
const REQ_B = '11111111-2222-3333-4444-5555555555b2'
const read = p => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8')
const tempRow = (name, t0, launchId) => {
  const row = pendingFriend({ node: 'w', device: '辦公室', name, profileId: 'claude', mode: 'window', t0 })
  return withLaunchId([row], row.id, launchId)[0]
}
const A = tempRow('小甲', 1, LAUNCH_A)
const B = tempRow('小乙', 2, LAUNCH_B)
const askOf = (id, launchId, name) => remoteRow({
  id, partner_id: null, window_name: name, launch_id: launchId, ask_kind: 'window',
  prompt_text: 'Do you trust the files in this folder?', options: [{ n: 1, label: '是' }],
})
const askA = () => askOf(REQ_A, LAUNCH_A, '小甲')
const askB = () => askOf(REQ_B, LAUNCH_B, '小乙')
const listOf = (...rows) => normalizeList({ requests: rows })

test('#4769 挑列：挑第一個真的有請求的暫時列，都沒有就挑第一列', () => {
  assert.equal(pendingAskRow([A, B], 'me', '', listOf(askB())), B)
  assert.equal(pendingAskRow([A, B], 'me', '', listOf(askA(), askB())), A)
  assert.equal(pendingAskRow([A, B], 'me', '', []), A)
  assert.equal(pendingAskRow([A, B], 'me', B.id, listOf(askB())), A)
})

test('#4769 挑列：框開著的那一列還是候選就留在那列，不在候選了才照清單挑', () => {
  assert.equal(pendingAskRow([A, B], 'me', '', listOf(askA(), askB()), B.id), B)
  assert.equal(pendingAskRow([A, B], 'me', '', listOf(askA()), B.id), B)
  assert.equal(pendingAskRow([A, B], 'me', B.id, listOf(askA(), askB()), B.id), A)
  assert.equal(pendingAskRow([A, B], 'me', '', listOf(askB()), 'gone'), B)
  assert.equal(pendingAskRow([A, B], 'me', A.id, listOf(askA(), askB()), A.id), B)
})

test('#4769 一輪只問一次後台，同一輪就拿到第二列的請求', async () => {
  const f = fakes()
  f.world.requests = [askB(), remoteRow()]
  const picker = rowAskPicker({ rows: () => [A, B], selfNode: () => 'me', viewingId: () => '', boxOn: () => '', remote: f.remote })
  const api = createDeskAskApi({ friend: picker.friend, selfNode: () => 'me', local: f.local, remote: picker.remote })
  const got = await api.permReqList()
  assert.deepEqual(got.requests.map(r => r.id), [REQ_B])
  assert.equal(f.seen.listed, 1)
  assert.equal(picker.friend(), B)
})

test('#4769 後台查不到時丟錯照舊往外丟、記住的清單不清空；格式不對當沒有請求', async () => {
  const f = fakes()
  f.world.requests = [askB()]
  let fail = false
  const remote = { permReqList: async () => { if (fail) throw new Error('沒網路'); return f.remote.permReqList() }, permReqDecide: f.remote.permReqDecide }
  const picker = rowAskPicker({ rows: () => [A, B], selfNode: () => 'me', viewingId: () => '', boxOn: () => '', remote })
  await picker.remote.permReqList()
  fail = true
  await assert.rejects(picker.remote.permReqList(), /沒網路/)
  assert.equal(picker.friend(), B)
  fail = false
  f.world.requests = 'oops'
  await picker.remote.permReqList()
  assert.equal(picker.friend(), A)
  await picker.remote.permReqDecide({ id: REQ_B, choiceN: 1, hash: 'h' })
  assert.deepEqual(f.seen.decided, [{ id: REQ_B, choiceN: 1, hash: 'h' }])
})

test('#4769 查詢途中主框不再看暫時列：照查之前那一列濾，不丟錯', async t => {
  for (const after of [null, { id: 'p1', node: 'w', partnerId: 'pid-1' }]) {
    const f = fakes()
    f.world.requests = [askA(), askB()]
    let cur = A
    const remote = { permReqList: async () => { const raw = await f.remote.permReqList(); cur = after; return raw }, permReqDecide: f.remote.permReqDecide }
    const api = createDeskAskApi({ friend: () => cur, selfNode: () => 'me', local: f.local, remote })
    const got = await api.permReqList()
    assert.deepEqual(got.requests.map(r => r.id), [REQ_A])
  }
})

test('#4769 查詢途中主框換看另一列暫時列：照新那一列濾', async () => {
  const f = fakes()
  f.world.requests = [askA(), askB()]
  let cur = A
  const remote = { permReqList: async () => { const raw = await f.remote.permReqList(); cur = B; return raw }, permReqDecide: f.remote.permReqDecide }
  const api = createDeskAskApi({ friend: () => cur, selfNode: () => 'me', local: f.local, remote })
  const got = await api.permReqList()
  assert.deepEqual(got.requests.map(r => r.id), [REQ_B])
})

const wired = (t, rows) => start(t, {
  friend: rows[0], roster: rows,
  wire: ({ remote, boxOn }) => rowAskPicker({ rows: () => rows, selfNode: () => 'me', viewingId: () => '', boxOn, remote }),
})

test('#4769 只有第二列有請求：一輪就把框掛在第二列，可以按', async t => {
  const a = wired(t, [A, B])
  a.world.requests = [askB()]
  await a.tick(POLL_MS)
  await flush()
  assert.equal(a.ask.askBody.value?.ask.friendId, B.id)
  assert.equal(a.ask.askBox.value?.mode, 'choose')
  assert.equal(a.seen.listed, 1)
})

test('#4769 框掛在第二列之後第一列也來了請求：框不跳，也不被當成已處理', async t => {
  const a = wired(t, [A, B])
  a.world.requests = [askB()]
  await a.tick(POLL_MS)
  await flush()
  a.world.requests = [askA(), askB()]
  await a.tick(WATCH_MS)
  await flush()
  assert.equal(a.ask.askBody.value?.ask.friendId, B.id)
  assert.equal(a.ask.askBody.value?.ask.cur.id, REQ_B)
  assert.equal(a.ask.askBox.value?.mode, 'choose')
})

test('#4769 第二列的請求被電腦處理掉：結果畫面留在第二列、標題是第二列的名字', async t => {
  const a = wired(t, [A, B])
  a.world.requests = [askB()]
  await a.tick(POLL_MS)
  await flush()
  a.world.requests = []
  await a.tick(WATCH_MS)
  await flush()
  assert.equal(a.ask.askBody.value?.ask.friendId, B.id)
  assert.equal(a.ask.askBox.value?.mode, 'done')
  assert.match(a.ask.askBox.value?.title ?? '', /小乙/)
})

test('#4769 兩列都有請求：掛第一列', async t => {
  const a = wired(t, [A, B])
  a.world.requests = [askA(), askB()]
  await a.tick(POLL_MS)
  await flush()
  assert.equal(a.ask.askBody.value?.ask.friendId, A.id)
})

test('#4769 清單頁接線：第二份詢問的挑列與後台都走 rowAskPicker', () => {
  const src = read('ui/pages/list/use-desk-ask.mjs')
  assert.equal(src.match(/rowAskPicker\(/g)?.length, 1)
  assert.doesNotMatch(src, /pendingAskRow/)
})

const listPage = async (t, requests, view = 'list') => {
  const saved = host
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  setHost(makeHost({ core: { invoke: async cmd => (cmd === 'perm_req_list' ? { requests, recent: [] } : null) } }))
  const boot = mountComponent({ render: () => null })
  t.after(() => boot.unmount())
  const { useDeskAsk } = await import('../../ui/pages/list/use-desk-ask.mjs')
  let got
  const m = mountComponent({
    setup() {
      const { ref, reactive } = globalThis.Vue
      got = useDeskAsk({ view: ref(view), ui: reactive({ active: A.id }), friends: ref([]), pendingRows: ref([A]), selfNode: 'me', signedIn: () => true, say: () => {}, hub: { on: () => {} }, open: () => {}, paneOnly: ref('list') })
      got.setPane(A.id, { termBar: { ready: true, on: false }, toggleTerm: () => {}, scrollDown: () => {} })
      return () => null
    },
  })
  t.after(() => { m.unmount(); setHost(saved) })
  t.mock.timers.tick(POLL_MS)
  await flush()
  return got
}

test('#4769 名單列上的詢問框不出「開啟終端」：那一列有終端窗格也一樣', async t => {
  const ask = await listPage(t, [{ ...askA(), options: [] }])
  assert.equal(ask.rowAskBody.value?.ask.friendId, A.id)
  assert.equal(ask.rowAskBox.value?.mode, 'away')
})

test('#4769 名單列上的詢問框可以選時，也不出「看畫面」', async t => {
  const ask = await listPage(t, [askA()])
  assert.equal(ask.rowAskBox.value?.mode, 'choose')
  assert.equal(ask.rowAskBox.value?.see, '')
})

test('#4769 對照：同一份窗格接在主框，看著那一列時會出「開啟終端」', async t => {
  const ask = await listPage(t, [{ ...askA(), options: [] }], 'chat')
  assert.equal(ask.askBody.value?.ask.friendId, A.id)
  assert.equal(ask.askBox.value?.mode, 'open')
})
