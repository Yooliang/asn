import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { buildLaunchRequest, launchVendorCards, remoteAutoRun } from '../../ui/lib/mobile/mobile-launch.mjs'

const rust = readFileSync(new URL('../../src-tauri/src/launch/profiles.rs', import.meta.url), 'utf8')
const [, ownId, ownLabel] = /const OWN_PROGRAMS: [^=]+= \[\("([^"]+)", "([^"]+)"/.exec(rust)
const own = { id: ownId, label: ownLabel, mode: 'background', engine: 'acp', login: 'unknown' }
const pi = { id: 'pi', label: 'pi', mode: 'window', engine: 'pi' }
const models = [{ provider: 'minimax', model: 'MiniMax-M3.1' }]
const form = { node: 'PC', name: '小迷', cwd: 'D:/work', first: '' }
const cards = launcher => launchVendorCards(launcher).filter(c => /minimax/i.test(c.label))
const send = (launcher, card) => {
  const auto = remoteAutoRun(card, launcher)
  return buildLaunchRequest({ ...form, profile: card.profileId }, { run: auto.run, row: card, launcher })
}

test('#1918 MiniMax 自己的程式和經 pi 的代號不能一樣：一樣的話畫面分不出按了哪一張，經 pi 開的會漏帶模型', () => {
  const both = { profiles: [pi, own], pi_models: models }
  const shown = cards(both)
  assert.deepEqual(shown.map(c => c.id).sort(), ['mcode', 'minimax'])
  const byId = id => shown.find(c => c.id === id)
  assert.deepEqual(send(both, byId('mcode')), { node: 'PC', name: '小迷', cwd: 'D:/work', first_message: null, profile: 'mcode' })
  assert.deepEqual(send(both, byId('minimax')), { node: 'PC', name: '小迷', cwd: 'D:/work', first_message: null, profile: 'pi', pi_provider: 'minimax', pi_model: 'MiniMax-M3.1' })
})

test('#1918 只裝 mcode：自己的那張開得了，經 pi 的那張照舊寫尚未安裝；只有 pi 的電腦跟原本一樣', () => {
  const only = cards({ profiles: [own] })
  assert.deepEqual(only.map(c => [c.id, c.disabled, c.badge.kind]), [['mcode', false, ''], ['minimax', true, 'missing']])
  assert.equal(send({ profiles: [own] }, only[0]).profile, 'mcode')
  assert.deepEqual(cards({ profiles: [pi], pi_models: models }).map(c => c.id), ['minimax'])
})

test('#1918 設備頁：裝了 mcode 的電腦寫 MiniMax，不另外多一家看不懂的', () => {
  const friends = [{ node: 'PC', device: '工作機', agent: 'w1', engine: 'minimax', status: 'online', kind: null }]
  const pc = buildDeviceTree({ friends, nodeOrder: ['PC'], launchers: { PC: { profiles: [own] } } }).find(d => d.key === 'PC')
  assert.deepEqual(pc.vendors.filter(v => /mcode|minimax/i.test(v.key + v.label)).map(v => [v.key, v.label]), [['minimax', 'MiniMax']])
})
