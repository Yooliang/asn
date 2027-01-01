import { test } from 'node:test'
import assert from 'node:assert/strict'
import { managePanelItems, partnerMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { sharedWhy } from '../../ui/lib/partner/partner-ops.mjs'

const F = (agent, o = {}) => ({ id: `P/${agent}`, partnerId: 'p_00000000000000005890', node: 'P', agent, nick: agent, device: '家用機', status: 'online', engine: 'claude', ...o })
const ctx = { machines: { P: { online: true, launcher: { profiles: [] } } }, loaded: true, signedIn: true, checking: false, authError: '', loadError: '' }
const NOT_ACP = {
  'Claude 在線': F('a'), 'Claude 忙碌': F('b', { status: 'busy' }), 'Claude 離線': F('c', { status: 'offline' }),
  'pi 在線': F('d', { engine: 'pi' }), '雲端代理': F('e', { engine: 'grok', kind: 'grok' }), '其他引擎': F('f', { engine: 'codex' }),
}
const ACP = { '內建通道在線': F('g', { engine: 'gemini' }), '內建通道已停止': F('h', { engine: 'grok', status: 'stopped' }) }
const keysOf = items => items.map(i => i.key)

test('#5890 一般視窗、pi、雲端代理、其他引擎：電腦右鍵與「管理」都沒有「重開」「移除」，也不會冒出「只用在背景夥伴」那行說明', () => {
  for (const [name, f] of Object.entries(NOT_ACP)) {
    for (const items of [partnerMenuItems(f, ctx), managePanelItems(f, ctx, [])]) {
      assert.ok(!keysOf(items).includes('p:restart'), `${name}：不該有重開`)
      assert.ok(!keysOf(items).includes('p:remove'), `${name}：不該有移除`)
      const { notes, rows } = sharedWhy(items)
      assert.ok(![...notes, ...rows.map(r => r.why)].some(s => s.includes('只用在背景夥伴') || s.includes('只用在內建通道')), `${name}：${JSON.stringify(notes)}`)
    }
  }
})

test('#5890 一般視窗的「關閉視窗」照舊在（換班接手之後、封存之前，#7388）且能按', () => {
  const items = partnerMenuItems(NOT_ACP['Claude 在線'], ctx)
  assert.deepEqual(keysOf(items), ['p:info', 'p:note', 'p:rename', 'p:handover', 'p:close', 'p:archive'])
  assert.equal(items.find(i => i.key === 'p:close').label, '關閉視窗')
  assert.equal(items.find(i => i.key === 'p:close').ok, true)
})

test('#5890 內建通道：沒有「移除」，改成「關閉視窗」與「封存」兩項，跟一般視窗一樣；「重開」照舊只給內建通道', () => {
  for (const [name, f] of Object.entries(ACP)) {
    for (const items of [partnerMenuItems(f, ctx), managePanelItems(f, ctx, [])]) {
      const keys = keysOf(items)
      assert.ok(!keys.includes('p:remove'), `${name}：不該有移除`)
      assert.ok(keys.includes('p:close') && keys.includes('p:archive') && keys.includes('p:restart'), `${name}：${keys}`)
      assert.equal(items.find(i => i.key === 'p:close').label, '關閉視窗', name)
    }
    const phone = buildPartnerMenu(f, ctx, 'phone')
    assert.ok(!keysOf(phone).includes('remove'), `${name} 手機`)
    assert.equal(phone.find(i => i.key === 'close').label, '關閉視窗', `${name} 手機`)
    assert.ok(keysOf(phone).includes('archive') && keysOf(phone).includes('restart'), `${name} 手機`)
  }
  assert.equal(partnerMenuItems(ACP['內建通道在線'], ctx).find(i => i.key === 'p:archive').ok, true, '在線的內建通道能封存')
  assert.equal(partnerMenuItems(ACP['內建通道已停止'], ctx).find(i => i.key === 'p:archive').ok, true, '已停止的內建通道能封存')
})

test('#5890 電腦與手機同一份判斷：右鍵有沒有「重開」、有沒有「移除」，跟手機「⋯」一樣', () => {
  for (const [name, f] of Object.entries({ ...NOT_ACP, ...ACP })) {
    const desk = keysOf(partnerMenuItems(f, ctx)).map(k => k.slice(2)).filter(k => ['restart', 'remove'].includes(k))
    const phone = keysOf(buildPartnerMenu(f, ctx, 'phone')).filter(k => ['restart', 'remove'].includes(k))
    assert.deepEqual(desk, phone, name)
  }
})
