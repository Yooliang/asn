import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { EMPTY_PINS, pinChat } from '../../ui/lib/chat/chat-pins.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const friend = (node, name, o = {}) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const friends = [
  friend('Q', '舊訊息', { lastAt: 100 }), friend('Q', '新訊息', { lastAt: 300 }), friend('Q', '釘住的'),
  friend('Q', '封存的', { archived: true, lastAt: 900 }), friend('Q', '程式本身', { engine: 'asn' }),
  friend('R', '別台的', { lastAt: 999 }), friend('P', '本機的'),
]
const machines = { P: { platform: 'windows' }, Q: { platform: 'windows' }, R: { platform: 'macos' } }
const base = { friends, nodeOrder: ['P', 'Q', 'R'], selfNode: 'P', machines, now: NOW }
const rowOf = (rows, key) => rows.find(d => d.key === key)
const tree = o => buildDeviceTree({ ...base, ...o })

test('#3494 設備樹每一列都帶 asnVersion：有多個視窗取最新版、沒有回報是空字串；本機沒有名單回報時用自己的版本', () => {
  const asn = { Q: [{ status: 'online', version: '0.3.17' }, { status: 'busy', version: '0.3.19' }], R: [] }
  const rows = tree({ asn, version: '0.3.19' })
  assert.equal(rowOf(rows, 'Q').asnVersion, '0.3.19')
  assert.equal(rowOf(rows, 'R').asnVersion, '')
  assert.equal(rowOf(rows, 'P').asnVersion, '0.3.19', '本機名單上沒有自己的 ASN 列，版本取本機自己知道的')
  assert.equal(rowOf(tree({ asn: {} }), 'Q').asnVersion, '')
})

test('#3494 電腦與手機設備列的夥伴清單走同一個函式：同樣的名單排出同樣的順序，手機類設備是 null', () => {
  const pins = pinChat(EMPTY_PINS, fid('Q', '釘住的'), 1).state
  const phone = acctDeviceTree({ ...base, pins })
  const desk = withDeviceBuddies(tree({}), { friends, selfNode: 'P', pins })
  const names = (rows, key) => rowOf(rows, key).buddies.map(f => f.nick)
  assert.deepEqual(names(desk, 'Q'), ['釘住的', '新訊息', '舊訊息'])
  assert.deepEqual(names(desk, 'Q'), names(phone, 'Q'))
  assert.deepEqual(names(withDeviceBuddies(tree({}), { friends, selfNode: 'P' }), 'Q'), ['新訊息', '舊訊息', '釘住的'], '沒傳釘選就沒有釘選在前，所以電腦的設備頁一定要傳')
  assert.deepEqual(names(desk, 'R'), ['別台的'])
  const withPhone = withDeviceBuddies([{ key: 'M', kind: '手機' }, { key: 'Q', kind: '電腦' }], { friends })
  assert.equal(withPhone[0].buddies, null)
  assert.deepEqual(withPhone[1].buddies.map(f => f.nick), ['新訊息', '舊訊息', '釘住的'])
})

test('#3494 電腦的設備頁與手機的設備頁都經過 withDeviceBuddies，沒有各自再排一份夥伴清單', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  for (const f of ['pages/list/use-devices-voice.mjs', 'lib/mobile/mobile-acct.mjs']) assert.match(read(f), /withDeviceBuddies\(/, `${f} 沒有用共用的夥伴清單函式`)
  assert.doesNotMatch(read('lib/mobile/mobile-acct.mjs'), /rosterGroups/, '手機又自己排一份夥伴清單了')
  const voice = read('pages/list/use-devices-voice.mjs')
  assert.match(voice, /withDeviceBuddies\(buildDeviceTree\(\{[\s\S]*?\}\), \{[^}]*\bpins: chatPins\.value\b[^}]*\}\)\)/, '電腦的設備頁沒有把聊天釘選（chatPins）傳給 withDeviceBuddies，釘選的夥伴不會排在前面')
  assert.match(voice, /\bchatPins\b[^}]*\} from '\.\/startup-prefs\.mjs'/, 'chatPins 要取自電腦存聊天釘選的那一份（startup-prefs.mjs）')
})

test('#3882 離線設備顯示最後版本、最低版本不進客戶端：在線列優先、沒回報的台不編版本', () => {
  const rows = tree({ asn: { Q: [] }, asnLast: { Q: { version: '0.3.20', updatedAt: '2026-12-10T00:00:00Z' } }, minSupported: '0.3.18', version: '0.3.25' })
  assert.equal(rowOf(rows, 'Q').asnVersion, '0.3.20')
  assert.equal('minSupported' in rowOf(rows, 'Q'), false)
  assert.equal(rowOf(rows, 'R').asnVersion, '')
  const qRows = Object.fromEntries(rowOf(rows, 'Q').identity.rows.map(r => [r.key, r.value]))
  assert.equal(qRows.version, '0.3.20')
  assert.equal('minSupported' in qRows, false)
  const phone = acctDeviceTree({ ...base, asn: { Q: [] }, asnLast: { Q: { version: '0.3.20', updatedAt: '' } }, minSupported: '0.3.18' })
  assert.equal('minSupported' in rowOf(phone, 'Q'), false)
  const online = tree({ asn: { Q: [{ status: 'online', version: '0.3.25' }] }, asnLast: { Q: { version: '0.3.20', updatedAt: '' } } })
  assert.equal(rowOf(online, 'Q').asnVersion, '0.3.25')
})
