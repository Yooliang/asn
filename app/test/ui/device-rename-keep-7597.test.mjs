import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { fid } from '../fake-relay.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const friends = [
  { id: fid('Q', '甲'), node: 'Q', agent: '甲', nick: '甲', status: 'online', kind: 'claude', lastAt: 3, device: '書房' },
  { id: fid('H', '乙'), node: 'H', agent: '乙', nick: '乙', status: 'online', kind: 'claude', lastAt: 2, device: '客廳' },
]
const devices = () => withDeviceBuddies(buildDeviceTree({
  friends, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '1', nodeNames: { H: '客廳', Q: '書房' },
  machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } }, asn: {}, nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends, selfNode: 'H' })
const WHY = '現在連不上 ASN，請稍後再試。'

const LAYOUTS = {
  寬版: () => ({ catKey: 'devices' }),
  手機: () => narrowPanelProps(acctPage('Q'), {}),
}
async function open(layout, cloud = null) {
  let st
  const m = mountComponent(SettingsPanel, Vue => {
    st = Vue.reactive({ devices: cloud ? [] : devices(), accounts: {}, version: '1', known: null, renameError: '', renameNode: '' })
    const cloudClaim = cloud ? createCloudClaim({ api: cloud, reactive: Vue.reactive, status: async () => ({ signed_in: true }) }) : null
    return { st, meAv: '', ...LAYOUTS[layout](), ...(cloudClaim ? { cloudClaim } : {}) }
  })
  await settle(m)
  const btn = text => [...m.container.querySelectorAll('button')].filter(b => b.textContent.trim() === text)
  const input = () => m.container.querySelector('form.dv-rename input, form.m-known-edit input')
  const click = async b => { assert.ok(b, '找不到按鈕'); await m.trigger(b, 'click'); await settle(m) }
  if (!m.container.querySelector('.dvid-actions, .m-dv-actions')) await click(btn('詳情').at(-1))
  const save = async name => {
    if (name !== undefined) { input().value = name; await m.trigger(input(), 'input') }
    await m.trigger(input().closest('form'), 'submit'); await settle(m)
  }
  const fail = async (text = WHY) => { Object.assign(st, { renameNode: 'Q', renameError: text }); await settle(m) }
  const acts = () => (m.emitted('act') ?? []).filter(a => a[0].startsWith('device-rename')).map(a => a[0])
  const errors = () => [...m.container.querySelectorAll('.asn-status')].filter(e => e.textContent.includes(WHY))
  return { m, st, btn, input, click, save, fail, acts, errors }
}

for (const layout of Object.keys(LAYOUTS)) {
  test(`#7597 ${layout}：改名沒存成，輸入框留著剛打的名字，原因寫在框下面一次`, async () => {
    const p = await open(layout)
    try {
      await p.click(p.btn('改名')[0])
      await p.save('新書房')
      assert.equal(p.input(), null, '送出後先收起來')
      await p.fail()
      assert.equal(p.input()?.value, '新書房')
      assert.equal(p.errors().length, 1)
      assert.ok(p.input().closest('form').contains(p.errors()[0]))
      p.m.clearEmitted()
      await p.save()
      assert.deepEqual(p.acts(), ['device-rename-clear', 'device-rename'], '再送之前先清掉上一次的原因，連續失敗才看得出來')
      Object.assign(p.st, { renameError: '' }); await settle(p.m)
      await p.fail()
      assert.equal(p.input()?.value, '新書房')
      await p.click(p.btn('取消')[0])
      Object.assign(p.st, { renameError: '', renameNode: '' }); await settle(p.m)
      await p.click(p.btn('改名')[0])
      assert.equal(p.input().value, '書房')
      assert.equal(p.errors().length, 0)
    } finally { p.m.unmount() }
  })
}

test('#7597 雲端代理改名沒存成也一樣；改成功就收起來', async () => {
  let down = true, name = '代理甲'
  const p = await open('寬版', {
    list: async () => ({ nodes: [{ id: 'C1', name, kind: 'cloud', created_at: '2026-11-01T00:00:00Z', last_seen_at: '2026-12-01T00:00:00Z' }] }),
    rename: async (id, next) => { if (down) throw new Error('network error'); name = next },
  })
  try {
    await p.click(p.btn('改名')[0])
    await p.save('代理乙')
    assert.equal(p.input()?.value, '代理乙')
    assert.ok(p.input().closest('form').querySelector('.asn-status')?.textContent.trim(), '要看得到原因')
    down = false
    await p.save()
    assert.equal(p.input(), null)
    assert.equal(name, '代理乙')
    assert.equal(p.m.container.querySelector('.dv-cards .asn-status[role=status]')?.textContent.trim() ?? '', '')
  } finally { p.m.unmount() }
})

test('#7597 雲端代理撤銷沒成功，詳情上看得到原因', async () => {
  const p = await open('寬版', {
    list: async () => ({ nodes: [{ id: 'C1', name: '代理甲', kind: 'cloud', last_seen_at: '2026-12-01T00:00:00Z' }] }),
    revoke: async () => { throw new Error('network error') },
  })
  try {
    await p.click(p.m.container.querySelector('.dv-revoke'))
    await p.click(p.m.container.querySelector('.asn-confirm button:last-child'))
    assert.ok(p.btn('改名').length, '還留在詳情')
    assert.ok(p.m.container.querySelector('.dv-cards .asn-status')?.textContent.trim(), '要看得到原因')
  } finally { p.m.unmount() }
})
