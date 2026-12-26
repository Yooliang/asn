import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { withCloudKeys } from '../../ui/lib/settings/wide-device.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { narrowPageHead, narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.now()
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friends = [
  { id: fid('Q', '甲'), node: 'Q', agent: '甲', nick: '甲', status: 'online', kind: 'claude', lastAt: 3, device: '書房' },
  { id: fid('C1', '丙'), node: 'C1', agent: '丙', nick: '丙', status: 'online', kind: 'claude', lastAt: 1, device: '有夥伴的代理' },
]
const devices = () => buildDeviceTree({ friends, nodeOrder: ['Q'], selfNode: 'H', now: NOW, version: '1', nodeNames: { Q: '書房', C1: '有夥伴的代理' }, machines: { Q: { platform: 'windows' } }, asn: {}, cloudNodes: ['C1'] })

function agents() {
  const nodes = [
    { id: 'C1', name: '有夥伴的代理', online: true, last_seen_at: new Date(NOW).toISOString() },
    { id: 'C2', name: '雲端小幫手', online: true, last_seen_at: new Date(NOW).toISOString() },
    { id: 'C3', name: '等著的', online: false, last_seen_at: null },
  ]
  return { list: async () => ({ nodes: nodes.map(n => ({ ...n })) }), rename: async (id, name) => { nodes.find(n => n.id === id).name = name; return { ok: true, name, changed: true } } }
}

async function open(at, props) {
  let st, claim
  const m = mountComponent(SettingsPanel, Vue => {
    st = Vue.reactive({ devices: devices(), accounts: {}, version: '1', known: null, renameError: '', renameNode: '' })
    claim = createCloudClaim({ api: agents(), reactive: Vue.reactive, status: async () => ({ signed_in: true }) })
    return { st, meAv: '', cloudClaim: claim, ...props(at) }
  })
  await settle(m)
  const head = () => narrowPageHead(acctPage(at), { devices: withCloudKeys(st.devices, claim), hiddenTag: '已隱藏' })
  return { m, head }
}
const narrow = at => narrowPanelProps(acctPage(at), {})

test('#8171 窄版與手機打開還沒有夥伴報到的雲端代理：標題寫名字、「雲端」與在不在線', async () => {
  for (const [at, title, online] of [['C2', '雲端小幫手', { text: '在線', cls: 'on' }], ['C3', '等著的', { text: '離線中', cls: 'off' }]]) {
    const { m, head } = await open(at, narrow)
    try { assert.deepEqual(head(), { title, tags: [{ text: '雲端', cls: 'kind' }, online] }) } finally { m.unmount() }
  }
})

test('#8171 標題跟寬版詳情那一行寫的一樣', async () => {
  const { m, head } = await open('C2', () => ({ catKey: 'devices', deviceStack: true }))
  try {
    await m.trigger(m.find('[data-dev="C2"] > button:last-child'), 'click')
    await settle(m)
    const wide = m.find('.m-dv-headtx') ?? m.find('.dv-headtx')
    assert.ok(wide, '寬版詳情有標題列')
    const h = head()
    assert.equal(wide.textContent.replace(/\s+/g, ''), [h.title, ...h.tags.map(t => t.text)].join('').replace(/\s+/g, ''))
  } finally { m.unmount() }
})

test('#8171 改名存好，標題馬上換', async () => {
  const { m, head } = await open('C2', narrow)
  try {
    const btn = t => m.findAll('button').find(b => b.textContent.trim() === t)
    await m.trigger(btn('改名'), 'click')
    await settle(m)
    const input = m.find('form.dv-rename input') ?? m.find('form.m-known-edit input')
    input.value = '樓上代理'
    await m.trigger(input, 'input')
    await m.trigger(input.closest('form'), 'submit')
    await settle(m)
    assert.equal(head().title, '樓上代理')
  } finally { m.unmount() }
})

test('#8171 名單上已經有的設備照名單那一列，不會多一列；清單頁沒有標頭', async () => {
  const { m } = await open('Q', narrow)
  try {
    const list = devices(), claim = { add: { state: { rows: [{ id: 'C1', name: '另一個名字', state: 'waiting' }, { id: 'C2', name: '雲端小幫手', state: 'online' }] } } }
    const all = withCloudKeys(list, claim)
    assert.deepEqual(all.map(d => d.key), [...list.map(d => d.key), 'C2'])
    assert.equal(all.find(d => d.key === 'C1'), list.find(d => d.key === 'C1'))
    assert.equal(withCloudKeys(list, null).length, list.length)
    assert.equal(narrowPageHead(acctPage(), { devices: all }), null)
    assert.equal(narrowPageHead(acctPage('Q'), { devices: all }).title, list.find(d => d.key === 'Q').identity.title)
  } finally { m.unmount() }
})

test('#8171 名單頁的窄版標題與設定頁的清單用同一份雲端代理列', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/use-devices-voice.mjs'), /narrowPageHead\(narrowFourthSt\.fourth\?\.page, \{ devices: withCloudKeys\(deviceTree\.value, cloudClaim\),/)
  assert.match(read('pages/list/list.js'), /useDevicesVoice\(\{[^\n]* cloudClaim,/)
  assert.match(read('lib/settings/settings-panel.mjs'), /\.map\(cloudDeviceRow\)/)
  assert.doesNotMatch(read('lib/settings/settings-panel.mjs'), /cloudOnly: true/)
})
