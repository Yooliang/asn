import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { overlayLocal } from '../../ui/lib/partner/local-status.mjs'
import { MAYBE_STUCK_AFTER_MS } from '../../ui/lib/partner/partner-state.mjs'
import { SCREEN_STATUS, statusLook } from '../../ui/lib/partner/partner-status.mjs'
import { overlayPresence } from '../../ui/lib/partner/presence-status.mjs'
import { statusGroupOf } from '../../ui/lib/roster/activity.mjs'
import { isTabBusy } from '../../ui/lib/roster/ctabs.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { chatStateIn } from '../../ui/lib/notice/ask-box.mjs'
import { toastView } from '../../ui/lib/notice/toast-notify.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { AsnAvatar } = await import('../../ui/lib/avatar/avatar-badge.mjs')
const { CallView } = await import('../../ui/lib/call/call-view.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const NOW = Date.parse('2026-12-24T10:00:00Z')
const OLD = NOW - MAYBE_STUCK_AFTER_MS - 60_000
const PID = 'p_44444444444444444444'
const { label, hint } = SCREEN_STATUS.maybe_stuck
const claude = (over = {}) => ({ name: 'T-丁', status: 'busy', cwd_label: 'proj', engine: 'claude', partner_id: PID, state_source: 'claude-plugin', ...over })
const listed = (over, node = 'B') => buildFriends([{ id: node, name: '那台', agents: [claude(over)] }], { selfNode: 'A', selfName: 'A-ASN', now: NOW })[0]
const inMap = f => new Map([[f.id, { ...f, backendStatus: f.status, backendNeedsInput: f.needsInput }]])
const tick = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }

test('#6562 這台現讀的視窗帶了進度時間：不會兩秒後又被蓋回忙碌；一有進度就變回忙碌', () => {
  const f = listed({ progress_at: OLD }, 'A')
  assert.equal(f.status, 'maybe_stuck')
  const window = over => ({ name: 'T-丁', status: 'busy', detail: '', context_pct: null, elevated: false, state_source: 'claude-plugin', ...over })
  const local = over => (overlayLocal(inMap(f), 'A', [window(over)], new Map([[f.id, 'proj']]), new Set(), NOW) ?? inMap(f)).get(f.id).status
  assert.equal(local({ progress_at: OLD }), 'maybe_stuck')
  assert.equal(local({ progress_at: null }), 'busy')
  assert.equal(local({ status: 'idle', progress_at: OLD }), 'online')
})

test('#6562 電腦端現讀視窗時補上同一份停滯記錄，欄位名跟名單一樣', () => {
  const src = fs.readFileSync(new URL('../../src-tauri/src/lib/partner_cmds.rs', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('async fn local_windows'), src.indexOf('async fn partner_repo'))
  assert.ok(body.indexOf('bridge::roster::apply_stalled(&mut list, &launch::progress::stalled_sessions())') > 0)
  assert.ok(body.includes('"progress_at": w.progress_at'))
})

test('#6562 別台的即時忙閒：還在忙就維持可能停住了，閒下來就變線上', () => {
  const f = listed({ progress_at: OLD })
  const now = code => (overlayPresence(inMap(f), 'A', { joined: true, by_node: { B: { [PID]: code } } }, NOW) ?? inMap(f)).get(f.id).status
  assert.deepEqual([now('b'), now('i'), now('w')], ['maybe_stuck', 'online', 'away'])
  let map = inMap(f)
  const seen = ['b', 'b', 'i', 'b', 'b'].map(code => { map = overlayPresence(map, 'A', { joined: true, by_node: { B: { [PID]: code } } }, NOW) ?? map; return map.get(f.id).status })
  assert.deepEqual(seen, ['maybe_stuck', 'maybe_stuck', 'online', 'busy', 'busy'], '閒過再忙是新的工作，舊的進度時間不算')
})

test('#6562 可能停住了算還在忙：跟忙碌同一組、分頁算在忙、通知前往對話時算沒在等', () => {
  for (const status of ['busy', 'maybe_stuck']) {
    const f = { id: 'B/x', status, onRoster: true, activity: 'active' }
    assert.equal(statusGroupOf(f), 'busy', status)
    assert.equal(isTabBusy(f), true, status)
    assert.equal(chatStateIn([f])('B/x'), false, status)
  }
})

test('#6562 圓點用登記的那個現成樣式，每一種畫面狀態都對得到自己的樣式名', () => {
  for (const [status, s] of Object.entries(SCREEN_STATUS)) assert.equal(statusLook(status), s.look ?? status)
  assert.deepEqual([statusLook('怪東西'), statusLook(undefined)], ['怪東西', undefined])
  const want = `st-${SCREEN_STATUS.maybe_stuck.look}`
  const shown = [
    [AsnAvatar, { src: 'data:,', status: 'maybe_stuck', pinned: true }, ['.dp', '.pin-dot']],
    [CallView, { name: '甲', status: 'maybe_stuck', state: { phase: 'listening', seconds: 0, level: 0 } }, ['.dp']],
  ]
  for (const [component, props, spots] of shown) {
    const m = mountComponent(component, V => V.reactive(props))
    try { for (const at of spots) assert.ok(m.find(at).className.includes(want), `${component.name} ${at}`) } finally { m.unmount() }
  }
  assert.equal(toastView(new URLSearchParams('status=maybe_stuck'), { isAvatarDataUrl: () => true, autoAvatarDataUrl: () => '' }).status, SCREEN_STATUS.maybe_stuck.look)
  const raw = /'st-' \+ (?:t|friend|c|x\.friend)\.status/
  for (const file of ['pages/list/list.html', 'parts/phone-frame.mjs']) assert.doesNotMatch(fs.readFileSync(new URL(`../../ui/${file}`, import.meta.url), 'utf8'), raw, file)
})

test('#6562 打開對話：標題下有一行說可能停住了、可以做什麼；電腦與手機都有；有進度就不出現', async () => {
  const text = async (over, extra = {}) => {
    const m = mountComponent(ChatPane, V => V.reactive({ friend: listed(over), log: [], active: true, selfNode: 'A', eventHub: { readyFor: async () => {}, subscribe: () => () => {} }, ...extra }), { globals: { emo: s => s } })
    try { await tick(m); return m.container.textContent } finally { m.unmount() }
  }
  const phone = { noBar: true, phone: true, viewActive: true, hideBusyWarn: true }
  for (const extra of [{}, phone]) {
    const seen = await text({ progress_at: OLD }, extra)
    assert.ok(seen.includes(`${label}：${hint}。`), seen.slice(0, 200))
    assert.ok(!(await text({}, extra)).includes(label))
  }
})
