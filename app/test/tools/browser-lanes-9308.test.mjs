import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { laneCount } from '../../../build/lib/cli-flags.mjs'
import { stepsOf, jobsOf } from '../helpers/workflow-model.mjs'
import { connect } from '../smoke/lib/cdp-lib.mjs'
import { runLanes, shareOf } from '../smoke/lib/lanes.mjs'
import { heaviestFirst } from '../smoke/shots/settings-effects-lib.mjs'

const tick = () => new Promise(r => setImmediate(r))
const lanesOf = () => {
  const seen = { opened: 0, open: 0, most: 0 }
  const open = async body => {
    seen.opened++; seen.open++; seen.most = Math.max(seen.most, seen.open)
    try { await body(seen.opened) } finally { seen.open-- }
  }
  return { seen, open }
}

test('#9308 同時開幾個瀏覽器：每一項都做到、只做一次，不會開超過指定的數量', async () => {
  const { seen, open } = lanesOf()
  const done = [], errors = []
  await runLanes({ lanes: 3, jobs: [1, 2, 3, 4, 5, 6, 7], open, onError: e => errors.push(e.message), work: async (lane, job) => { await tick(); done.push([lane, job]) } })
  assert.deepEqual(done.map(d => d[1]).sort(), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual([seen.opened, seen.most, errors.length], [3, 3, 0])
  assert.equal(new Set(done.map(d => d[0])).size, 3, '三個都要分到事做')
})

test('#9308 事情比瀏覽器少：不多開', async () => {
  const { seen, open } = lanesOf()
  await runLanes({ lanes: 4, jobs: ['a', 'b'], open, onError: assert.fail, work: tick })
  assert.equal(seen.opened, 2)
})

test('#9308 有一個瀏覽器開不起來：要報出來，剩下的事由別的做完', async () => {
  let n = 0
  const done = [], errors = []
  await runLanes({ lanes: 2, jobs: [1, 2, 3], onError: e => errors.push(e.message), open: async body => { if (++n === 1) throw new Error('開不起來'); await body(n) }, work: async (lane, job) => { done.push(job) } })
  assert.deepEqual([done, errors], [[1, 2, 3], ['開不起來']])
})

test('#9308 全部都開不起來：沒做到的不能當成做完', async () => {
  const errors = []
  await runLanes({ lanes: 2, jobs: [1, 2, 3], onError: e => errors.push(e.message), open: async () => { throw new Error('開不起來') }, work: assert.fail })
  assert.deepEqual(errors, ['開不起來', '開不起來', '還有 3 項沒有做到'])
})

test('#9308 有一項做到一半出錯：講得出是哪一項，同一個瀏覽器接著做下一項', async () => {
  const { seen, open } = lanesOf()
  const done = [], errors = []
  await runLanes({ lanes: 1, jobs: [{ name: '甲', bad: true }, { name: '乙' }], open, onError: e => errors.push(e.message), work: async (lane, job) => { if (job.bad) throw new Error('畫不出來'); done.push(job.name) } })
  assert.deepEqual([done, errors, seen.opened], [['乙'], ['甲：畫不出來'], 1])
})

test('#9308 瀏覽器做到一半關掉：只有手上那一項算失敗，剩下的留給還開著的做', async () => {
  const { open } = lanesOf()
  const tried = [], errors = []
  await runLanes({ lanes: 2, jobs: [1, 2, 3, 4, 5, 6], open, alive: lane => lane !== 1, onError: e => errors.push(e.message), work: async (lane, job) => { await tick(); tried.push([lane, job]); if (lane === 1) throw new Error('連線斷了') } })
  assert.deepEqual(tried.map(t => t[1]).sort(), [1, 2, 3, 4, 5, 6])
  assert.equal(tried.filter(t => t[0] === 1).length, 1)
  assert.deepEqual(errors, ['1：連線斷了', '有一個瀏覽器中途關掉了，剩下的由別的做'])
})

test('#9308 瀏覽器自己關掉：等著的和之後的要求都要馬上失敗，不能一直等；自己收掉的不算', async t => {
  const Real = globalThis.WebSocket
  t.after(() => { globalThis.WebSocket = Real })
  const made = []
  globalThis.WebSocket = class { constructor() { made.push(this); setImmediate(() => this.onopen()) } send() {} close() { this.onclose() } }
  const cdp = await connect('ws://x')
  const waiting = cdp.send('Target.getTargets')
  assert.equal(cdp.alive(), true)
  made[0].onclose()
  await assert.rejects(waiting, /斷了/)
  await assert.rejects(cdp.send('Page.enable'), /斷了/)
  assert.equal(cdp.alive(), false)
  const mine = await connect('ws://x')
  let failed = false
  mine.send('Browser.close').catch(() => { failed = true })
  mine.close()
  await tick()
  assert.equal(failed, false)
})

test('#9308 目錄頁分段：各段合起來是全部，沒有少也沒有重複', () => {
  for (const [count, parts] of [[46, 3], [46, 1], [2, 3], [7, 2]]) {
    const all = [...Array(parts).keys()].flatMap(part => shareOf(count, part, parts))
    assert.deepEqual(all.sort((a, b) => a - b), [...Array(count).keys()], `${count} 格分 ${parts} 段`)
  }
})

test('#9308 重的先做；沒有紀錄可以估的當最重，順序照舊', () => {
  const weight = { a: 3, b: 0, c: 9, d: 9, e: 0 }
  assert.deepEqual(heaviestFirst(['a', 'b', 'c', 'd', 'e'], k => weight[k]), ['b', 'e', 'c', 'd', 'a'])
})

test('#9308 --lanes 只收 1 到 99 的整數', () => {
  assert.deepEqual(['1', '3', '12', '0', '-1', '1.5', 'x', '', undefined, '100'].map(laneCount), [1, 3, 12, 0, 0, 0, 0, 0, 0, 0])
})

test('#9308 CI 上預覽站和設定效果紀錄都要同時開幾個瀏覽器，不要一項一項等', () => {
  const jobs = jobsOf(fs.readFileSync(new URL('../../../.github/workflows/asn-ui-shots.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
  for (const [job, script] of [['web-preview', 'site_demo/check.mjs'], ['ui-shots-effects', 'settings-effects.mjs']]) {
    const run = stepsOf(jobs[job]).map(s => String(s.run ?? '')).find(r => r.includes(script)) ?? ''
    assert.ok(laneCount(/--lanes (\S+)/.exec(run)?.[1]) >= 2, `${job}：${run}`)
  }
})
