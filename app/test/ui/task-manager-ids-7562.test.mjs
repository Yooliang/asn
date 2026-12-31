import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { TEXT, createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { PID, fid } from '../fake-relay.mjs'

const friend = (key, o = {}) => ({ id: fid('P', key), node: 'P', agent: '小牧', nick: '小牧', engine: 'claude', status: 'offline', partnerId: PID('P', key), ...o })
const OPS = { signedIn: true, loaded: true, machines: { P: { online: true, launcher: { profiles: [] } } } }

function controller(snapshot, friends, runOp) {
  const ran = [], told = []
  const tm = createTaskManager({
    tell: (...a) => told.push(a),
    api: { taskManagerList: async () => snapshot }, getFriends: () => friends, getSelfNode: () => 'P', getOpsCtx: () => OPS,
    runOp: runOp ?? (async (_, f, op) => { ran.push([f.partnerId, op]); return { phase: 'done', text: '已喚醒，視窗開好了。' } }),
    setTimer: () => 1, clearTimer: () => {}, log: () => {},
  })
  return { tm, ran, told }
}

async function panel(tm, seen = {}) {
  const st = {
    devices: [withIdentity({ key: 'P', label: 'P', self: true, kind: '電腦', online: true, onlineText: '在線', reportedText: '', empty: '', vendors: [] })],
    accounts: { allowSwitch: false, current: null, autoNote: '', msg: '' }, known: { peers: [], busy: false },
    quotaReaders: { extraDirs: [], status: {}, minimax: [], busy: false, msg: '' }, taskMgr: tm.view(),
    bridge: { busy: false, error: '' }, notify: {}, nowPlaying: { on: false }, log: [], version: '1', upd: { status: { tone: '', head: '', lines: [] } },
  }
  const m = mountComponent(SettingsPanel, Vue => ({ meAv: '', st: seen.st = Vue.reactive(st), catKey: 'devices', dev: 'P', caps: capsDesktop }))
  await m.trigger(await waitFor(() => m.findByText('工作管理員')), 'click')
  return m
}

test('#7562 認得但沒在跑：按喚醒真的叫得醒那一位，同名的兩位各叫各的', async () => {
  const names = ['第一位', '第二位']
  const { tm, ran, told } = controller({ rows: [], known: names.map(n => ({ name: '小牧', engine: 'claude', partner_id: PID('P', n) })) }, names.map(n => friend(n)))
  tm.open(); await waitFor(() => tm.view().loaded)
  const m = await panel(tm)
  try {
    const buttons = await waitFor(() => { const b = m.findAll('.tm-known button'); return b.length === 2 && b })
    for (const b of buttons) await m.trigger(b, 'click')
    for (const [op, value] of m.emitted('act').filter(a => a[0] === 'tm-wake')) { assert.equal(op, 'tm-wake'); await tm.wake(String(value ?? '')) }
    assert.deepEqual(ran, names.map(n => [PID('P', n), 'resume']))
    assert.deepEqual(told, names.map(() => ['已喚醒，視窗開好了。']))
  } finally { m.unmount(); tm.close() }
})

test('#7562 同名的兩位，第一位離開清單：留下來的那一列還是第二位', async () => {
  const names = ['第一位', '第二位']
  const { tm } = controller({ rows: [], known: names.map(n => ({ name: '小牧', engine: 'claude', partner_id: PID('P', n) })) }, names.map(n => friend(n)))
  tm.open(); await waitFor(() => tm.view().loaded)
  const seen = {}
  const m = await panel(tm, seen)
  try {
    const second = (await waitFor(() => { const l = m.findAll('.tm-known li'); return l.length === 2 && l }))[1]
    seen.st.taskMgr = { ...tm.view(), known: tm.view().known.slice(1).map(k => ({ ...k, doing: true })) }
    const left = await waitFor(() => { const l = m.findAll('.tm-known li'); return l.length === 1 && l })
    assert.equal(left[0].querySelector('button').textContent.trim(), '喚醒中…')
    assert.ok(left[0] === second, '同名時認代號，不會把第一位的那一列拿來給第二位用')
  } finally { m.unmount(); tm.close() }
})

test('#7562 舊記錄沒有代號：照舊說是舊版開的，不給喚醒鈕', async () => {
  const { tm } = controller({ rows: [], known: [{ name: '小牧', engine: 'claude', partner_id: null }] }, [friend('第一位')])
  tm.open(); await waitFor(() => tm.view().loaded)
  const [k] = tm.view().known
  assert.deepEqual([k.canWake, k.why], [false, TEXT.noCodeWake])
  tm.close()
})

test('#7562 停止還在處理時：說正在處理，不用失敗的紅字；真的失敗才用', async () => {
  let finish
  const row = { kind: 'claude', name: '小牧', engine: 'claude', pid: 11, status: 'idle', by_asn: true, cwd: '', session_id: 's', live: true, partner_id: PID('P', '第一位') }
  const { tm } = controller({ rows: [row], known: [] }, [friend('第一位', { status: 'idle' })], (_, f, op, args, { onUpdate }) => {
    onUpdate({ phase: 'working', text: '正在處理…' })
    return new Promise(done => { finish = () => done({ phase: 'failed', text: '沒有成功' }) })
  })
  tm.open(); await waitFor(() => tm.view().loaded)
  tm.ask(tm.view().rows[0].key)
  const stopped = tm.confirm()
  const look = async () => { const m = await panel(tm); try { return (await waitFor(() => m.document.querySelector('.tm-facts'))).parentElement.querySelector('.asn-status').className } finally { m.unmount() } }
  const working = await look()
  finish(); await stopped
  const failed = await look()
  assert.doesNotMatch(working, /k-fail/); assert.match(working, /k-busy/); assert.match(failed, /k-fail/)
  tm.close()
})
