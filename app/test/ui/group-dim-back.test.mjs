import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_DIMS, loadDims, rosterAtDefault, rosterPick } from '../../ui/lib/roster/dims.mjs'

const go = (cur, ...picks) => picks.reduce((d, [key, value]) => ({ ...d, ...rosterPick(d, key, value, { skin: 'aero' }) }), cur)

test('#7758 分頁依試了「狀態」再換回來，自己沒動過的分組依也回到「狀態」', () => {
  const start = loadDims({})
  const tried = go(start, ['tabDim', 'status'])
  assert.equal(tried.groupDim, 'engine')
  for (const back of ['device', 'engine', 'none']) assert.equal(go(tried, ['tabDim', back]).groupDim, 'status', back)
  assert.equal(rosterAtDefault(go(tried, ['tabDim', DEFAULT_DIMS.tabDim]), ['tabDim', 'groupDim', 'sortBy'], { skin: 'aero' }), true)
  assert.equal(go(loadDims(JSON.parse(JSON.stringify(tried))), ['tabDim', 'device']).groupDim, 'status', '中間關掉再打開也一樣')
})

test('#7758 自己選過的分組依不跟著改回去', () => {
  for (const group of ['engine', 'none']) assert.equal(go(loadDims({}), ['groupDim', group], ['tabDim', 'status'], ['tabDim', 'device']).groupDim, group)
  assert.equal(go(loadDims({ tabDim: 'status', groupDim: 'device' }), ['tabDim', 'none']).groupDim, 'device')
})
