import test from 'node:test'
import assert from 'node:assert/strict'
import { createListPace } from '../../ui/lib/core/paced-query.mjs'
import { bellJobs } from '../../ui/lib/rooms/bell-rooms.mjs'
import { createRemoteUpdateFlow, remoteUpdatesFrom } from '../../ui/lib/update/remote-update-flow.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const MIN = 60_000
const LIVE = { mail_ms: 7_200_000, list_ms: 7_200_000, resume_ms: 600_000, for_ms: 3 * MIN }
const DOWN = { mail_ms: 120_000, list_ms: 0, for_ms: 0 }

function world({ tells = true, live = true } = {}) {
  const w = { at: 1_000_000, live, tells, broken: false, state: null, asks: 0, jobs: [] }
  const now = () => w.at
  const pace = createListPace({ now })
  const setTimer = (run, ms) => { const job = { run, at: w.at + ms }; w.jobs.push(job); return job }
  const clearTimer = job => { w.jobs = w.jobs.filter(j => j !== job) }
  const api = {
    remoteStatus: async () => {
      w.asks++
      if (w.broken) throw new Error('連不上')
      return { nodes: [{ id: 'W', update: w.state }], ...(w.tells ? { tells: true } : {}) }
    },
    remoteRequest: async () => { w.state = { state: 'pending' } },
  }
  const flow = createRemoteUpdateFlow({ mine: { value: {} }, errs: {}, unread: { value: false }, pace, api, errorText: String, isHidden: () => false, now, setTimer, clearTimer, log() {} })
  const tell = () => pace.set(w.live ? LIVE : DOWN)
  const run = async minutes => {
    const before = w.asks, end = w.at + minutes * MIN
    while (w.at < end) {
      w.at += 5_000
      if (w.at % MIN < 5_000) tell()
      for (const job of w.jobs.filter(j => j.at <= w.at)) { clearTimer(job); await job.run() }
    }
    return w.asks - before
  }
  tell()
  return Object.assign(w, { flow, pace, run, setTimer, clearTimer })
}
const started = async o => { const w = world(o); await w.flow.look(); return w }

test('#8901 沒人動、連線正常：六小時只有兩小時一次的保底，不再每五分鐘問', async () => {
  const w = await started()
  assert.equal(await w.run(6 * 60), 3)
})

test('#8901 連線斷著、舊後台沒說會通知：照原本每五分鐘問', async () => {
  for (const o of [{ live: false }, { tells: false }]) {
    const w = await started(o)
    assert.equal(await w.run(60), 12, JSON.stringify(o))
  }
})

test('#8901 中途斷線：五分鐘內回到原節奏；接回來先補問一次才放慢', async () => {
  const w = await started()
  await w.run(32)
  w.live = false
  assert.equal(await w.run(30), 6)
  w.live = true
  assert.equal(await w.run(60), 1)
})

test('#8901 讀失敗就不放慢，讀到為止', async () => {
  const w = await started()
  w.broken = true
  await w.flow.look()
  assert.equal(await w.run(30), 6)
  w.broken = false
  assert.equal(await w.run(60), 1)
})

test('#8901 更新在跑時照原本每 15 秒問，跑完才放慢', async () => {
  const w = await started()
  await w.flow.request('W')
  assert.equal(await w.run(10), 40)
  w.state = null
  await w.run(1)
  assert.equal(await w.run(60), 0)
})

test('#8901 別台送出更新：收到通知問一次，接著每 15 秒跟進度', async () => {
  const w = await started()
  w.pace.onChanged('remote_update', () => { w.said = w.flow.look() })
  await w.run(20)
  w.state = { state: 'pending' }
  const before = w.asks
  w.pace.set({ changed: bellJobs({ kind: 'remote_update' }).changed })
  await w.said
  assert.equal(w.asks - before, 1)
  assert.equal(await w.run(5), 20)
})

test('#8901 設定視窗：剛打開馬上問，之後定時那次連線正常就不問', async () => {
  const w = await started()
  const sent = []
  const panel = remoteUpdatesFrom({ state: () => null, send: c => sent.push(c), setTimer: w.setTimer, clearTimer: w.clearTimer })
  panel.look()
  await w.run(6)
  assert.deepEqual(sent, [{ op: 'remote-update-look' }, { op: 'remote-update-look', again: true }])
  const asked = async c => { const before = w.asks; await w.flow.look({ again: c.again === true }); return w.asks - before }
  assert.deepEqual([await asked(sent[0]), await asked(sent[1])], [1, 0])
  w.live = false
  w.pace.set(DOWN)
  assert.equal(await asked(sent[1]), 1)
})

test('#8901 清單頁真的接上：放慢看即時連線、收到通知和連線接回來都問一次', () => {
  const roster = jsSource('ui/pages/list/core-roster.mjs')
  assert.match(roster, /createRemoteUpdateFlow\(\{[^}]*pace: listPace/)
  assert.match(roster, /listPace\.onChanged\('remote_update', askRemoteUpd\)/)
  assert.match(roster, /listPace\.onTurn\(\(\) => \{ if \(listPace\.resuming\(\)\) askRemoteUpd\(\) \}\)/)
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /remoteFlow\.look\(\{ again: c\.again === true \}\)/)
})
