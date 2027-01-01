import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLOSED_REASONS, menuItems, opFormError, isNoManageMode } from '../../ui/lib/partner/partner-ops.mjs'
import { WHY_MAX, briefWhy, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const friend = { id: 'L/阿明', partnerId: 'p_00000000000000000081', node: 'L', agent: '阿明', nick: '阿明', status: 'idle', engine: 'claude', kind: 'claude' }
const ctxOf = machine => ({ machines: machinesByNode({ machines: [{ node: 'L', online: true, launcher: null, platform: 'linux', ...machine }] }), loaded: true, signedIn: true, supported: true })
const item = (ctx, key) => menuItems(friend, ctx).find(i => i.key === key)

const rs = srcModule('bridge/launcher.rs')
const RESPOND = rs.match(/pub const CLOSED_RESPOND_MODE: &str = "([^"]*)";/)?.[1]
const SHORT = '那台是自動回信模式，不能管理'

test('#8007 橋上報的自動回信原因句與前端登記的是同一句，句型和收件匣那句一樣', () => {
  assert.ok(RESPOND)
  assert.equal(CLOSED_REASONS.respondMode, RESPOND)
  assert.equal(RESPOND.replace('自動回信模式', '收件匣模式'), CLOSED_REASONS.inboxMode)
})

test('#8007 自動回信模式的電腦：詳情、改名、關閉、換班都灰，講自動回信模式，不送出去等三分鐘', () => {
  const ctx = ctxOf({ launch_closed_reason: RESPOND })
  assert.equal(isNoManageMode(ctx.machines.L), true)
  for (const key of ['info', 'rename', 'close', 'handover']) {
    const it = item(ctx, key)
    assert.equal(it.ok, false, key)
    assert.equal(it.reason, RESPOND, key)
    assert.equal(opFormError(friend, key, {}, it), RESPOND, key)
  }
})

test('#8007 選單最上面一行說明是自動回信模式（電腦右鍵、管理面板、手機都一樣），管理項目整組都灰（封存、看固定提醒不必動到視窗，照舊）', () => {
  const ctx = ctxOf({ launch_closed_reason: RESPOND })
  for (const surface of ['context', 'panel', 'phone']) {
    const rows = buildPartnerMenu(friend, ctx, surface)
    assert.ok(rows.length > 0, surface)
    assert.equal(rows[0].ok, false, surface)
    const reason = surface === 'phone' ? briefWhy(rows[0].reason) : rows[0].reason
    assert.equal(reason, SHORT, surface)
    assert.deepEqual(rows.filter(r => r.ok).map(r => r.key.replace('p:', '')), ['note', 'archive'], surface)
  }
  assert.ok([...SHORT].length <= WHY_MAX)
})

test('#8007 一般模式（asn-bridge run）與電腦版：詳情照舊可以按', () => {
  assert.equal(item(ctxOf({}), 'info').ok, true)
  assert.equal(item(ctxOf({ launch_closed_reason: CLOSED_REASONS.headlessNoConsent }), 'info').ok, true)
  const desk = { machines: machinesByNode({ machines: [{ node: 'L', online: true, platform: 'windows', launcher: { profiles: [{ id: 'claude' }] }, launch_closed_reason: null }] }), loaded: true, signedIn: true, supported: true }
  for (const key of ['info', 'rename', 'close', 'handover']) assert.equal(item(desk, key).ok, true, key)
})
