import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLOSED_REASONS, menuItems, opFormError, isInboxMachine } from '../../ui/lib/partner/partner-ops.mjs'
import { WHY_MAX, briefWhy } from '../../ui/lib/partner/partner-menu.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const friend = { id: 'P/claude', partnerId: 'p_00000000000000000001', node: 'P', agent: 'claude', nick: 'claude', status: 'idle', engine: 'claude', kind: 'claude' }
const acp = { ...friend, id: 'P/gemini', partnerId: 'p_00000000000000000002', agent: 'gemini', nick: 'gemini', engine: 'gemini', kind: 'gemini' }
const ctxOf = machine => ({ machines: machinesByNode({ machines: [{ node: 'P', online: true, launcher: null, platform: 'linux', ...machine }] }), loaded: true, signedIn: true, supported: true })
const item = (f, ctx, key) => menuItems(f, ctx).find(i => i.key === key)

const rs = srcModule('bridge/launcher.rs')
const INBOX = rs.match(/pub const CLOSED_INBOX_MODE: &str = "([^"]*)";/)?.[1]
const RESPOND = rs.match(/pub const CLOSED_RESPOND_MODE: &str = "([^"]*)";/)?.[1]

test('#2863 橋上報的原因句與前端登記的是同一句', () => {
  assert.ok(INBOX)
  assert.equal(CLOSED_REASONS.inboxMode, INBOX)
  assert.match(INBOX, /asn-bridge run/)
})

test('#2863 收件匣模式的電腦：詳情變灰並說明，不送出去等逾時', () => {
  const ctx = ctxOf({ launch_closed_reason: INBOX })
  for (const f of [friend, acp]) {
    const info = item(f, ctx, 'info')
    assert.equal(info.ok, false, f.engine)
    assert.equal(info.reason, INBOX)
    assert.equal(opFormError(f, 'info', {}, info), INBOX)
  }
  assert.equal(isInboxMachine(ctx.machines.P), true)
})

test('#2863 同一台的其他項目也講同一句，不再說「到電腦設定勾允許」', () => {
  const ctx = ctxOf({ launch_closed_reason: INBOX })
  for (const key of ['rename', 'model', 'close', 'handover']) {
    const it = item(friend, ctx, key)
    assert.equal(it.ok, false, key)
    assert.equal(it.reason, INBOX, key)
  }
})

test('#2863 一般模式的電腦詳情照舊可按（唯讀不需要開放遠端）；沒回報原因的舊橋也不受影響', () => {
  assert.equal(item(friend, ctxOf({}), 'info').ok, true)
  assert.equal(item(friend, ctxOf({ launch_closed_reason: CLOSED_REASONS.noConsent }), 'info').ok, true)
  assert.equal(item(friend, ctxOf({ launch_closed_reason: CLOSED_REASONS.headlessNoConsent }), 'info').ok, true)
  assert.equal(item(friend, ctxOf({ launcher: { profiles: [{ id: 'claude' }] }, launch_closed_reason: null }), 'info').ok, true)
})

test('#2863 選單簡短版不超過字數上限', () => {
  const short = briefWhy(INBOX)
  assert.equal(short, '那台是收件匣模式，不能管理')
  assert.ok([...short].length <= WHY_MAX)
})

test('自動回信模式的電腦：詳情變灰並說明，不送出去等逾時', () => {
  assert.ok(RESPOND)
  assert.equal(CLOSED_REASONS.respondMode, RESPOND)
  const ctx = ctxOf({ launch_closed_reason: RESPOND })
  for (const key of ['info', 'rename', 'model', 'close', 'handover']) {
    const it = item(friend, ctx, key)
    assert.equal(it.ok, false, key)
    assert.equal(it.reason, RESPOND, key)
  }
  assert.equal(briefWhy(RESPOND), '那台是自動回信模式，不能管理')
  assert.ok([...briefWhy(RESPOND)].length <= WHY_MAX)
})
