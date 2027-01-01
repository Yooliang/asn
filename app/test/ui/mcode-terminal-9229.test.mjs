import test from 'node:test'
import assert from 'node:assert/strict'
import { MODEL_CATALOG, channelRows, isTermProfile, runOptions } from '../../ui/lib/launch/model-catalog.mjs'
import { launchVendorCards } from '../../ui/lib/mobile/mobile-launch.mjs'
import { remoteModelRows, remoteTermProfile } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { vendorProfilesOf } from '../../ui/lib/device/device-tree.mjs'

const mini = MODEL_CATALOG.find(m => m.id === 'minimax')
const there = { profiles: [
  { id: 'mcode', label: 'MiniMax Code', mode: 'background', engine: 'acp', login: 'in' },
  { id: 'mcode-term', label: 'MiniMax（asn終端）', mode: 'term', engine: 'mcode' },
] }

test('#9229 MiniMax 可以開在 ASN 終端，寫明收不到信，預設還是背景那一種', () => {
  const { options, selected } = runOptions(mini, { local: true })
  const term = options.find(o => o.key === 'term')
  assert.deepEqual([term.ok, selected], [true, 'acp'])
  assert.match(term.note, /收不到信/)
  assert.deepEqual(channelRows(mini).filter(r => r.key === 'term').map(r => [r.statusText, r.why]), [['收不到信', '可以開在 ASN 終端，但收不到信']])
})

test('#9229 別台有回報才能在那台開，沒回報的寫只能在那台電腦上開', () => {
  const term = remoteTerm => runOptions(mini, { remoteTerm }).options.find(o => o.key === 'term')
  assert.equal(term(true).ok, true)
  assert.deepEqual([term(false).ok, term(false).why], [false, '只能在那台電腦上開'])
  assert.equal(remoteTermProfile(there, mini), 'mcode-term')
  assert.equal(remoteTermProfile({ profiles: there.profiles.slice(0, 1) }, mini), '')
})

test('#9229 多了終端這一種，開新夥伴和設備頁還是一家一列', () => {
  for (const mode of ['term', undefined]) {
    const launcher = { profiles: [there.profiles[0], { ...there.profiles[1], mode }] }
    assert.equal(isTermProfile(launcher.profiles[1]), true)
    assert.deepEqual(remoteModelRows(launcher).map(r => r.profileId), ['mcode'])
    assert.equal(launchVendorCards(launcher).filter(c => c.id === 'minimax').length, 1)
    assert.deepEqual(vendorProfilesOf(launcher).map(p => p.id), ['mcode'])
  }
})
