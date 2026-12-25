import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TaskNode } from '../../ui/lib/tasks/task-tree-view.mjs'
import { TEXT, createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { PID, fid } from '../fake-relay.mjs'

const ID = PID('P', '小牧')
const OPS = { signedIn: true, loaded: true, machines: { P: { online: true, launcher: { profiles: [] } } } }
const ROW = { kind: 'claude', name: '小牧', engine: 'claude', pid: 11, status: 'idle', by_asn: true, cwd: '', session_id: 's', live: true, partner_id: ID, compact: { count: 3, state: 'remind' } }
const friend = o => ({ id: fid('P', '小牧'), node: 'P', agent: '小牧', nick: '小牧', engine: 'claude', status: 'idle', partnerId: ID, ...o })

async function open(over = {}, who = friend()) {
  const host = createBannerHost({ log: () => {} })
  registerSink('A', bannerSink(host))
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows: [ROW], known: [{ name: '小牧二', engine: 'claude', partner_id: ID }] }), ...over.api },
    getFriends: () => [who], getSelfNode: () => 'P', getOpsCtx: () => OPS, runOp: over.runOp, setTimer: () => 1, clearTimer: () => {}, log: () => {},
  })
  tm.open(); await waitFor(() => tm.view().loaded)
  return { tm, top: () => host.current()?.text ?? '' }
}
const handoverLabel = node => { const m = mountComponent(TaskNode, { node, level: 3 }); try { return m.find('.tm-handover').textContent.trim() } finally { m.unmount() } }

test('#7582 按「交接」：做的時候按鈕寫交接中，那位在忙就在視窗頂端說是誰、為什麼', async () => {
  let answer
  const { tm, top } = await open({ api: { compactHandoffRequest: () => new Promise(r => { answer = r }) } })
  assert.equal(handoverLabel(tm.view().rows[0]), '交接')
  const going = tm.handover(ID)
  assert.equal(handoverLabel(tm.view().rows[0]), '交接中…')
  assert.equal(top(), '')
  answer(true); await going
  assert.equal(top(), '小牧：這位正在處理另一個操作，這次沒有交接')
  assert.equal(handoverLabel(tm.view().rows[0]), '交接')
  tm.close()
})

test('#7582 交接失敗：視窗頂端寫原因；成功開始就不說，馬上重讀清單', async () => {
  const bad = await open({ api: { compactHandoffRequest: async () => { throw new Error('secret-internal') } } })
  await bad.tm.handover(ID)
  assert.equal(bad.top(), `小牧：${TEXT.handoverFail}`)
  bad.tm.close()
  let reads = 0
  const good = await open({ api: { compactHandoffRequest: async () => false, taskManagerList: async () => { reads++; return { rows: [ROW], known: [] } } } })
  const before = reads
  await good.tm.handover(ID)
  assert.equal(good.top(), '')
  assert.equal(reads, before + 1)
  good.tm.close()
})

test('#7582 按「喚醒」：做的時候那一位標成喚醒中；沒成功在視窗頂端寫原因，成功不說', async () => {
  const off = friend({ status: 'offline' })
  let answer
  const { tm, top } = await open({ api: { taskManagerList: async () => ({ rows: [], known: [{ name: '小牧二', engine: 'claude', partner_id: ID }] }) }, runOp: () => new Promise(r => { answer = r }) }, off)
  const doing = () => tm.view().known[0].doing
  assert.equal(doing(), false)
  let going = tm.wake(ID)
  assert.equal(doing(), true)
  answer({ phase: 'done', text: '已喚醒，視窗開好了。' }); await going
  assert.equal(doing(), false); assert.equal(top(), '')
  going = tm.wake(ID)
  answer({ phase: 'failed', text: '沒有成功：資料夾不見了' }); await going
  assert.equal(top(), '小牧：沒有成功：資料夾不見了')
  tm.close()
})

test('#7582 按「納入管理」「看畫面」做不到：原因也在視窗頂端', async () => {
  const { tm, top } = await open({ api: { taskManagerList: async () => ({ rows: [{ ...ROW, partner_id: null, by_asn: false }], known: [] }) } })
  assert.equal(tm.takeover(tm.view().rows[0].key), true)
  assert.equal(top(), `小牧：${TEXT.noCodeTakeover}`)
  assert.equal(tm.openScreen('等確認的'), false)
  assert.equal(top(), `等確認的：${TEXT.noPlace}`)
  tm.close()
})

test('#7582 確認停止時那個視窗已經不見了：框收起來，視窗頂端說一聲', async () => {
  let rows = [ROW]
  const { tm, top } = await open({ api: { taskManagerList: async () => ({ rows, known: [] }) } })
  tm.ask(tm.view().rows[0].key)
  assert.ok(tm.view().confirm)
  rows = []; await tm.refresh(); await tm.confirm()
  assert.equal(tm.view().confirm, null)
  assert.equal(top(), '這個視窗已經不在清單上了。')
  tm.close()
})
