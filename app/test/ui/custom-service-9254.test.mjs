import test from 'node:test'
import assert from 'node:assert/strict'
import { buildFriends, modelNote } from '../../ui/lib/roster/roster.mjs'
import { displayVendorKey, engineLabel, groupInDevice } from '../../ui/lib/roster/tabs.mjs'
import { VENDOR_ICON_KEYS, vendorBadgeHtml, vendorIconSvg } from '../../ui/lib/roster/vendor-icons.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { menuItems, piModelChoices } from '../../ui/lib/partner/partner-ops.mjs'
import { VENDOR_PI_PROVIDER, cleanPiModels, piChoiceFor } from '../../ui/lib/launch/pi-models.mjs'
import { switchModelsFor } from '../../ui/lib/launch/model-catalog.mjs'
import { withCodes } from '../fake-relay.mjs'

const member = (name, extra = {}) => ({ name, status: 'idle', cwd_label: '我的服務', engine: 'service', detail: null, ...extra })
const friendsOf = agents => buildFriends([withCodes({ id: 'H', name: '主機', agents })], { selfNode: 'self' })

test('_9254_依廠商分時自訂服務自成一組_有自己的名稱與中性小圖', () => {
  const friends = friendsOf([member('甲'), member('乙'), { name: '丙', status: 'idle', cwd_label: 'e', engine: 'claude' }])
  const groups = groupInDevice(friends, 'engine')
  assert.deepEqual(groups.map(g => [g.key, g.label, g.items.length]), [['engine:claude', 'Claude', 1], ['engine:service', '自訂服務', 2]])
  assert.equal(displayVendorKey(friends[0]), 'service')
  assert.ok(VENDOR_ICON_KEYS.includes('service'))
  assert.equal(vendorBadgeHtml(friends[0]), vendorIconSvg('service'))
  assert.notEqual(vendorIconSvg('service'), vendorIconSvg('other'))
  assert.equal(engineLabel('aegis'), 'Aegis', '舊設定的主機照舊')
})

test('_9254_服務有給模型就接在名稱後面_沒給或不安全的字不顯示', () => {
  const psm = extra => friendsOf([member('甲', extra)])[0].psm
  assert.equal(psm({ model: 'qwen3 30b' }), '我的服務・qwen3 30b')
  assert.equal(psm({ model: '公司模型-2' }), '我的服務・公司模型-2')
  assert.equal(psm({}), '我的服務')
  assert.equal(psm({ model: '<img src=x>' }), '我的服務')
  assert.equal(psm({ model: 'a'.repeat(61) }), '我的服務')
  assert.equal(modelNote({ engine: 'claude', model: 'claude-x' }), '', '別家照舊不加')
})

test('_9254_設備頁不把自訂服務當成要登入的廠商', () => {
  const dev = buildDeviceTree({ friends: friendsOf([member('甲'), { name: '丙', status: 'idle', cwd_label: 'e', engine: 'codex' }]) }).find(d => d.key === 'H')
  assert.deepEqual(dev.vendors.map(v => v.key), ['codex'])
})

test('_9254_切換模型_換班_喚醒都不適用_有寫原因', () => {
  const items = menuItems(friendsOf([member('甲', { model: 'm' })])[0], { signedIn: true, loaded: true, machines: { H: { online: true, launcher: { profiles: [] } } } })
  assert.ok(items.length && items.every(i => i.ok === false && i.reason))
})

test('_9254_pi_裡自己加的供應商照舊列得出每個模型_選得到也看得到', () => {
  const rows = [...['甲', '乙', '丙'].map((_, i) => ({ provider: 'aegis', model: `member-${i + 1}` })), { provider: 'anthropic', model: 'claude-sonnet-5' }]
  const listed = piModelChoices(switchModelsFor('pi', { piModels: cleanPiModels(rows) }), 'aegis/member-2')
  assert.deepEqual(listed.groups.find(g => g.provider === 'aegis').options.map(o => o.value), ['aegis/member-1', 'aegis/member-2', 'aegis/member-3'])
  assert.equal(listed.selected, 'aegis/member-2')
  assert.equal(VENDOR_PI_PROVIDER.aegis, 'aegis')
  assert.deepEqual(piChoiceFor('aegis', rows, { aegis: 'ready' }).models.map(m => m.model), ['member-1', 'member-2', 'member-3'])
  assert.equal(modelNote({ engine: 'pi', model: 'aegis/member-2' }), 'Pi aegis/member-2')
})
