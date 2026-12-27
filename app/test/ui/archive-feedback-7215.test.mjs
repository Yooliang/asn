import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createOpRunner, makeOpRun } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opLineNote, runFor } from '../../ui/lib/mobile/mobile-ops.mjs'
import { currentResult, dismissResult } from '../helpers/page-result.mjs'
import { PID, fid } from '../fake-relay.mjs'

const root = new URL('../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const F = (node, agent) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', device: '設備' })
const quiet = async fn => { const i = console.info, w = console.warn; console.info = () => {}; console.warn = () => {}; try { await fn() } finally { console.info = i; console.warn = w; dismissResult() } }

test('#7215 名單頁封存改走 opRunner＋makeOpRun，不再自己呼叫 runArchive 只在失敗時跳頂端橫幅', () => {
  const menu = read('ui/pages/list/buddy-menu.mjs')
  assert.match(menu, /createOpRunner, loadOpsContext, makeOpRun/)
  assert.match(menu, /run: makeOpRun\(\{ onArchived: async r => \{ if \(r\.ok\) await core\.refreshRoster\(\) \} \}\)/)
  assert.match(menu, /async function setArchived\(f, archived\) \{\n  await opRunner\.start\(f, archived \? 'archive' : 'unarchive', \{\}\)\n\}/)
  assert.doesNotMatch(menu, /runArchive\(opsApi/)
  assert.doesNotMatch(menu, /archiveResultText/)
})

test('#7215 封存與取消封存成功：對話底部那一條寫結果，名單立刻重讀', async () => {
  await quiet(async () => {
    for (const [op, archived, text] of [['archive', true, /已封存/], ['unarchive', false, /已取消封存/]]) {
      const calls = []
      let refreshed = 0
      const records = []
      const state = { runs: {} }
      const api = { partnerArchive: async b => { calls.push(b); return { ok: true } } }
      const runner = createOpRunner({ api, state, run: makeOpRun({ onArchived: async r => { if (r.ok) refreshed++ } }), onRecord: e => records.push(e), setTimer: () => 0, clearTimer: () => {} })
      const f = F('H', '小文')
      const v = await runner.start(f, op, {})
      assert.equal(v.phase, 'done')
      assert.match(v.text, text)
      assert.match(opLineNote(runFor(state.runs, f.id)).text, text)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].archived, archived)
      assert.equal(refreshed, 1)
      assert.deepEqual(records, [])
    }
  })
})

test('#7215 封存失敗：對話留一行夥伴名加原因，不叫人再按一次，名單不重讀', async () => {
  await quiet(async () => {
    let refreshed = 0
    const records = []
    const state = { runs: {} }
    const api = { partnerArchive: async () => { throw new Error('partner_archive HTTP 500 boom') } }
    const runner = createOpRunner({ api, state, run: makeOpRun({ onArchived: async r => { if (r.ok) refreshed++ } }), onRecord: e => records.push(e), setTimer: () => 0, clearTimer: () => {} })
    const f = F('H', '小文')
    const v = await runner.start(f, 'archive', {})
    assert.equal(v.phase, 'failed')
    assert.equal(v.noRetry, true)
    assert.equal(records.length, 1)
    assert.match(records[0].text, /^小文：.+/)
    assert.doesNotMatch(records[0].text, /再按一次|HTTP|500|boom/)
    assert.equal(currentResult().text, records[0].text)
    assert.equal(refreshed, 0)
    assert.deepEqual(state.runs, {})
  })
})

test('#7215 其他夥伴操作照舊走 runPartnerOp，不被封存接線改掉', async () => {
  await quiet(async () => {
    const sent = []
    const state = { runs: {} }
    const api = {
      partnerOp: async b => { sent.push(b); return { id: 'op-1' } },
      partnerOps: async () => ({ ops: [{ id: 'op-1', status: 'ok', result: {} }] }),
      partnerArchive: async () => { throw new Error('不該走到封存') },
    }
    const runner = createOpRunner({ api, state, run: makeOpRun({ onArchived: async () => { throw new Error('不該走到封存後處理') } }), setTimer: () => 0, clearTimer: () => {} })
    const f = F('H', '小文')
    const v = await runner.start(f, 'close', {})
    assert.equal(v.phase, 'done')
    assert.equal(sent.length, 1)
  })
})
