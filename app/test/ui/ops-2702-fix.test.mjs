// #2702 審查必修（手機封存失敗只出一次提示、白話句、無殘留的「重新整理名單」）。行為測試真的跑 createOpRunner＋makeOpRun。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createOpRunner, makeOpRun } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { UNKNOWN_PARTNER_PLAIN } from '../../ui/lib/partner/partner-ops.mjs'
import { showResult, currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { PID, fid } from '../fake-relay.mjs'

const rootUrl = new URL('../../', import.meta.url)
const read = f => readFileSync(new URL(f, rootUrl), 'utf8').replace(/\r\n/g, '\n')
const F = (node, agent, extra = {}) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', device: '設備', ...extra })
const quiet = async fn => { const i = console.info, w = console.warn; console.info = () => {}; console.warn = () => {}; try { await fn() } finally { console.info = i; console.warn = w; dismissResult() } }

// 取出手機真正的 onArchived 原始碼並執行（不抄第二份）
const mobileOnArchived = core => {
  const src = read('ui/pages/m/use-ops-requests.mjs')
  const a = src.indexOf('const onArchived = async r => {')
  const body = src.slice(a, src.indexOf('const opRunner = createOpRunner'))
  return new Function('core', 'showResult', `${body}\nreturn onArchived`)(core, showResult)
}

test('_2702_手機封存失敗_提示只出一次_夥伴名開頭_不含登記', async () => {
  await quiet(async () => {
    let refreshed = 0
    const onArchived = mobileOnArchived({ refreshRoster: async () => { refreshed++ } })
    const state = { runs: {} }
    const runner = createOpRunner({ api: { partnerArchive: async () => { throw new Error('boom') } }, state, run: makeOpRun({ onArchived }), setTimer: () => 0, clearTimer: () => {} })
    const seq0 = currentResult().seq
    await runner.start(F('H', '小文'), 'archive', {})
    assert.equal(currentResult().seq, seq0 + 1, '失敗只出一次結果提示')
    assert.equal(currentResult().kind, 'fail'); assert.ok(currentResult().text.startsWith('小文：'))
    assert.equal(refreshed, 0)
    dismissResult()
    // 還沒有夥伴代號：文字不含「登記」
    const seq1 = currentResult().seq
    await runner.start({ ...F('H', '小文'), partnerId: undefined }, 'archive', {})
    assert.equal(currentResult().seq, seq1 + 1)
    assert.doesNotMatch(currentResult().text, /登記/)
  })
})

test('_2702_手機封存成功_提示一次並重新拉名單', async () => {
  await quiet(async () => {
    let refreshed = 0
    const onArchived = mobileOnArchived({ refreshRoster: async () => { refreshed++ } })
    const runner = createOpRunner({ api: { partnerArchive: async () => ({ ok: true }) }, state: { runs: {} }, run: makeOpRun({ onArchived }), setTimer: () => 0, clearTimer: () => {} })
    const seq0 = currentResult().seq
    await runner.start(F('H', '小文'), 'archive', {})
    assert.equal(currentResult().seq, seq0 + 1); assert.equal(currentResult().kind, 'ok'); assert.equal(refreshed, 1)
  })
})

test('_2702_白話句_找不到夥伴那句不提名單', () => {
  assert.equal(UNKNOWN_PARTNER_PLAIN, 'ASN 找不到這位夥伴，可能已經關閉了。如果它還在，稍後再操作一次。')
})

test('_2702_app/ui 不再叫人重新整理名單', () => {
  const hits = []
  const walk = dir => { for (const n of readdirSync(dir)) { const p = `${dir}/${n}`; if (statSync(p).isDirectory()) walk(p); else if (/\.(mjs|js|html)$/.test(n) && /重新整理名單/.test(readFileSync(p, 'utf8'))) hits.push(p) } }
  walk(new URL('ui', rootUrl).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  assert.deepEqual(hits, [])
})
