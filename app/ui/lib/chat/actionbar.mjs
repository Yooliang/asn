import { headCallView } from '../call/head-call.mjs'
import { isDisplayOnly } from '../partner/display-only.mjs'
import { AsnDialog, closeUnlessBusy } from '../core/dialog.mjs'
import { LineIcon, itemIcon, isDangerItem } from './line-icons.mjs'
import { bindSwitchAsk, confirmText, copyManualCommand, createModelSwitcher, modelRecord, modelSwitchBlock, submitSwitch } from '../launch/model-switch.mjs'
import { SUBAGENT_POLL_MS, subagentView } from '../tasks/subagents.mjs'
import { idleCountOf, taskCountOf, taskView } from '../tasks/tasks.mjs'
import { CONSOLE_QUERY_TIMEOUT_MS, engineForProfile, withTimeout } from '../partner/partner-launch-ui.mjs'
import { opLineNote, runFor } from '../mobile/mobile-ops.mjs'
import { WAKE_ENGINES, initialOpsCtx, menuItems, partnerEngine, sharedWhy } from '../partner/partner-ops.mjs'
import { archiveResultText, runArchive } from '../partner/archive.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { usePaneTell } from './chatpane/pane-bar.mjs'
import { briefWhy, buildPartnerMenu } from '../partner/partner-menu.mjs'
import { AsnAvatar } from '../avatar/avatar-badge.mjs'
import { PartnerOpDialog, PartnerOpStrip, createOpRunner, loadOpsContext, pageFlights } from '../partner/partner-ops-ui.mjs'
import { INVITE_GUEST_WHY, INVITE_MENU_LABEL, INVITE_MENU_NOTE, canInviteFrom } from '../rooms/groups.mjs'
import { offlineView, roomHeadList } from '../rooms/group-offline.mjs'
import { placeMenu } from '../roster/menu-place.mjs'
import { focusMenu, hasFocus, leaveMenu, menuKeydown, openedByKey } from '../core/menu-keys.mjs'
import { winSize } from '../core/win-size.mjs'
import { TERM_BACK_TIP, TERM_BTN_TERM, TERM_LABEL, TERM_TIP, TERM_WAITING_NOTE, termButtonView } from '../term/term-entry.mjs'
import { PLATE_LABEL } from '../partner/partner-status.mjs'
import { TAKEOVER_LABEL, TAKEOVER_NOTE, TAKEOVER_TIP, TakeoverDialog, createTakeoverLook } from '../partner/takeover.mjs'

export function friendEngine(friend) {
  return friend?.engine || engineForProfile(friend?.launchProfile || 'claude')
}

/** 查詢回來時，畫面上的還是同一位夥伴嗎（名單每次更新會換新物件，不能只比物件本身）。 */
export function sameFriend(a, b) {
  if (!a || !b) return false
  return a === b || (Boolean(a.id) && a.id === b.id)
}


export function consoleBlock(friend, selfNode) {
  if (!friend) return '沒有選到夥伴'
  if (friend.room === true) return '群組沒有終端可看'
  if (friend.pending) return '視窗還在開啟中'
  if (partnerEngine(friend) === 'acp') return '內建通道執行，沒有視窗'
  if (friend.node !== selfNode) return '視窗在另一台電腦上'
  return ''
}
export function canOfferConsole(friend, selfNode) {
  return !consoleBlock(friend, selfNode)
}

/** 通話不能用的原因：夥伴要在線（離線的話信只會留在收發室，通話等不到回覆），而且這個環境有語音功能。 */
export function callBlock(friend, { hasVoice = true } = {}) {
  if (!friend) return '沒有選到夥伴'
  if (friend.room === true) return '群組不能通話'
  if (friend.pending) return '視窗還在開啟中'
  if (isDisplayOnly(friend)) return '只能顯示，不能通話'
  if (!hasVoice) return '這個畫面沒有語音功能'
  if (friend.status === 'offline') return '夥伴離線，不能通話'
  return ''
}
export function canOfferCall(friend, opts = {}) {
  return !callBlock(friend, opts)
}

export function wakeButtonView(friend, ctx = {}) {
  if (!friend || friend.pending || friend.room === true || friend.status !== 'offline' || !WAKE_ENGINES.includes(partnerEngine(friend))) return { show: false, ok: false, reason: '' }
  const it = menuItems(friend, ctx).find(i => i.key === 'resume')
  return it ? { show: true, ok: it.ok, reason: it.reason } : { show: false, ok: false, reason: '' }
}

export const BAR_KEYS = ['call', 'window', 'model', 'subs', 'tasks', 'manage']
export const ACP_LABEL = 'ACP 模式'
export const WAKE_LABEL = '喚醒'
export const TASKS_WHY = { none: '目前沒有背景工作', remote: '只有本機看得到列表', noApi: '這個畫面不能查看' }
export const PHONE_WHY = { window: '手機不能從這裡看終端', subs: '手機看不到子代理', tasks: '手機看不到工作列表' }
export const NO_TERM_WHY = '這位夥伴沒有可看的終端'
export const REOPEN_WHY = '重開這位夥伴後才能看終端'
export const BAR_LABEL = { call: '通話', window: TERM_LABEL, model: '切換模型', subs: '子代理', tasks: '工作項目', manage: '管理' }
const OFFLINE_WHY = '夥伴離線，要先喚醒'
const slot = (key, label, why) => ({ key, label, ok: !why, reason: why ? briefWhy(why) : '' })

function windowSlot(f, engine, ctx) {
  if (engine === 'acp') return { key: 'window', label: ACP_LABEL, ok: false, reason: '內建通道執行，沒有視窗' }
  if (ctx.termStuck === true && f.status === 'offline' && !ctx.phone) return { ...slot('window', ctx.termLabel || TERM_LABEL, ''), term: true }
  const wake = wakeButtonView(f, ctx.ops ?? {})
  if (wake.show) return { ...slot('window', WAKE_LABEL, wake.ok ? '' : (wake.reason || '現在不能喚醒')), wake: true }
  if (ctx.phone && !(ctx.termRemote === true && ctx.term === true)) return slot('window', TERM_LABEL, PHONE_WHY.window)
  if (ctx.term === true) return { ...slot('window', ctx.termLabel || TERM_LABEL, ''), term: true }
  if (ctx.takeover?.external) return { key: 'window', label: TAKEOVER_LABEL, ok: ctx.takeover.ok === true, reason: ctx.takeover.ok ? '' : ctx.takeover.reason, takeover: true }
  if (ctx.termWaiting === true) return slot('window', TERM_LABEL, TERM_WAITING_NOTE)
  if (ctx.termWhy) return { ...slot('window', TERM_LABEL, ctx.termWhy), termOff: true }
  const why = consoleBlock(f, ctx.selfNode) || (f.status === 'offline' ? OFFLINE_WHY : '') || (ctx.termNote ? REOPEN_WHY : NO_TERM_WHY)
  return slot('window', TERM_LABEL, why)
}
function modelQueryWhy(q) {
  if (!q) return ''
  if (q.state === 'checking') return '檢查中…'
  if (q.state === 'none') return q.reason || '找不到這個視窗'
  return Array.isArray(q.items) && q.items.length ? '' : '查不到可切換的模型'
}
// 夥伴管理（menuItems）那一項「切換模型」的原因：ACP、pi，以及手機（手機一律走遠端 partner_op）
function modelOpWhy(f, ctx) {
  const it = menuItems(f, ctx.ops ?? {}).find(i => i.key === 'model')
  return it ? it.reason : '這位夥伴不能切換模型'
}
function modelSlot(f, engine, ctx) {
  if (f.pending) return slot('model', BAR_LABEL.model, '視窗還在開啟中')
  if (ctx.phone) return slot('model', BAR_LABEL.model, (isDisplayOnly(f) ? '只能顯示，不能切換' : '') || modelOpWhy(f, ctx))
  if (!ctx.api) return slot('model', BAR_LABEL.model, '這個畫面不能切換模型')
  if (modelViaPartnerOp(f, ctx.selfNode)) return slot('model', BAR_LABEL.model, (engine === 'claude' && isDisplayOnly(f) ? '只能顯示，不能切換' : '') || modelOpWhy(f, ctx))
  const why = (isDisplayOnly(f) ? '只能顯示，不能切換' : '') || modelSwitchBlock(f, { selfNode: ctx.selfNode, engine: friendEngine(f) })
    || (f.status === 'offline' ? OFFLINE_WHY : '') || modelQueryWhy(ctx.modelQuery)
  return slot('model', BAR_LABEL.model, why)
}
function subsSlot(f, engine, ctx) {
  const why = (f.pending ? '視窗還在開啟中' : '') || (isDisplayOnly(f) ? '只能顯示，不能查看' : '') || (engine !== 'claude' ? '只有 Claude 有子代理' : '')
    || (ctx.phone ? PHONE_WHY.subs : '') || (f.node !== ctx.selfNode ? '視窗在另一台電腦上' : '') || (f.status === 'offline' ? OFFLINE_WHY : '') || (ctx.subagents ? '' : '這個畫面不能查看')
  return slot('subs', ctx.subLabel || BAR_LABEL.subs, why)
}
// 工作項目：件數從個人訊息讀（slot 多帶 count＝在跑的、idle＝閒置的，#1368）；在跑與閒置都 0 件、離線、開啟中反灰；
// 別台電腦的有件數也反灰（列表只有本機讀得到）；手機一律只看件數
function tasksSlot(f, ctx) {
  const gone = f.status === 'offline' || f.pending
  const count = gone ? 0 : taskCountOf(f.psm)
  const idle = gone ? 0 : idleCountOf(f.psm)
  const why = (f.pending ? '視窗還在開啟中' : '') || (f.status === 'offline' ? OFFLINE_WHY : '') || (count + idle > 0 ? '' : TASKS_WHY.none)
    || (ctx.phone ? PHONE_WHY.tasks : '') || (f.node !== ctx.selfNode ? TASKS_WHY.remote : '') || (ctx.tasks ? '' : TASKS_WHY.noApi)
  return { ...slot('tasks', BAR_LABEL.tasks, why), count, idle }
}

export function barSlots(friend, ctx = {}) {
  if (!friend) return BAR_KEYS.map(k => ({ key: k, label: BAR_LABEL[k], ok: false, reason: '沒有選到夥伴', ...(k === 'tasks' ? { count: 0, idle: 0 } : {}) }))
  const engine = partnerEngine(friend)
  return [
    slot('call', BAR_LABEL.call, callBlock(friend, { hasVoice: ctx.callable === true })),
    windowSlot(friend, engine, ctx),
    modelSlot(friend, engine, ctx),
    subsSlot(friend, engine, ctx),
    tasksSlot(friend, ctx),
    slot('manage', BAR_LABEL.manage, (ctx.manageCount ?? 0) > 0 ? '' : '沒有可管理的項目'),
  ]
}
export function modelViaPartnerOp(friend, selfNode) {
  const engine = partnerEngine(friend)
  return engine === 'acp' || engine === 'pi' || (engine === 'claude' && Boolean(selfNode && friend?.node) && friend.node !== selfNode)
}

const inviteItem = () => ({ key: 'invite', label: INVITE_MENU_LABEL, note: INVITE_MENU_NOTE })
export function groupMenuItems(friend) {
  if (friend?.room !== true) return []
  return [
    friend.guest === true ? { key: 'invite', label: INVITE_MENU_LABEL, ok: false, reason: INVITE_GUEST_WHY } : inviteItem(),
    { key: 'addai', label: '加我的另一個 AI' },
    { key: 'manage', label: '成員與設定' },
  ]
}
export function opsMenuItems(friend) {
  if (!friend || friend.room === true) return []
  return canInviteFrom(friend) ? [inviteItem()] : []
}

export function chatGroupItems(friend) {
  if (!friend) return []
  return friend.room === true ? groupMenuItems(friend) : opsMenuItems(friend)
}

// ---------- 現代外觀的頂部（#1421）：置中名牌＋右上「終端」「更多」 ----------
// 名牌的狀態字：離線寫「離線」（現代外觀把原本的收件人列藏起來，離線提示改由名牌承擔）
const PLATE_STATUS = PLATE_LABEL   // 狀態字來自 partner-status.mjs 的唯一對照表
export function nameplateView(friend) {
  const room = friend?.room === true
  const name = String(friend?.nick ?? '')
  const machine = room ? '' : String(friend?.device || friend?.machine || friend?.nodeName || '')
  const state = room ? '群組' : (PLATE_STATUS[friend?.status] ?? '')
  const sub = [machine, state].filter(Boolean).join('・')
  // machine／state／busy：LINE 外觀把「忙碌」包成黃色小標籤用（#1517 之 4）；其他外觀照舊只用 sub
  return { name, sub, machine, state, busy: !room && friend?.status === 'busy', room, offline: !room && friend?.status === 'offline', initial: [...name][0] ?? '', aria: `${name}${sub ? '，' + sub : ''}` }
}


export const MORE_OWN_KEYS = Object.freeze(['call', 'subs', 'tasks', 'takeover', 'p:model'])

export function moreMenuItems(friend, ctx = {}) {
  if (!friend) return []
  const slots = ctx.slots ?? {}
  const shared = chatGroupItems(friend).map(i => ({ ok: true, reason: '', ...i }))
  if (friend.room === true) return shared
  const manage = buildPartnerMenu(friend, ctx.ops ?? {}, 'more', { slots })
  const slotRow = (key, label, s) => ({ key, label, ok: s?.ok === true, reason: s?.ok === true ? '' : briefWhy(s?.reason ?? '') })
  const own = []
  if (slots.call) own.push(slotRow('call', BAR_LABEL.call, slots.call))
  if (slots.subs) own.push(slotRow('subs', ctx.subLabel || BAR_LABEL.subs, slots.subs))
  if (slots.tasks) own.push(slotRow('tasks', slots.tasks.count > 0 ? `${BAR_LABEL.tasks}（${slots.tasks.count}）` : BAR_LABEL.tasks, slots.tasks))
  if (slots.window?.takeover) own.push({ key: 'takeover', label: slots.window.label, ok: slots.window.ok, reason: slots.window.reason, note: TAKEOVER_NOTE })
  const head = [...manage, ...shared.map((i, n) => (n === 0 && manage.length ? { ...i, sep: true } : i))]
  return [...head, ...own.map((i, n) => (n === 0 && head.length ? { ...i, sep: true } : i))]
}


export function partnerMenuItems(friend, ctx = {}) {
  return buildPartnerMenu(friend, ctx, 'context')
}

/** 「管理」選單的完整項目：共用清單（buildPartnerMenu 的 panel：拿掉喚醒，已在第 2 格）＋分隔線＋邀請等（extra＝opsMenuItems）。 */
export function managePanelItems(friend, ctx = {}, extra = []) {
  const partner = buildPartnerMenu(friend, ctx, 'panel')
  const rest = extra.map((i, n) => ({ ...i, ok: true, reason: '', sep: n === 0 && partner.length > 0 }))
  return [...partner, ...rest]
}

const MANAGE_TIP = '詳情、改名、邀請成員等管理動作'

const openMenu = { shut: null }
function takeMenuTurn(shut) {
  if (openMenu.shut !== shut) openMenu.shut?.()
  openMenu.shut = shut
}

function usePopover({ emit, anchorOf, blocked = () => false, canPick = it => it.ok !== false, focusBack = false }) {
  const { ref, reactive, nextTick, watch, onMounted, onBeforeUnmount } = globalThis.Vue
  const open = ref(false)
  const btn = ref(null), pop = ref(null)
  const pos = reactive({ x: 0, y: 0, ready: false })
  async function place() {
    await nextTick()
    if (!btn.value || !pop.value) return
    const p = placeMenu(anchorOf(btn.value.getBoundingClientRect()), { w: pop.value.offsetWidth, h: pop.value.offsetHeight }, winSize())
    Object.assign(pos, { x: p.x, y: p.y, ready: true })
  }
  async function enter() {
    await place()
    await nextTick()
    focusMenu(pop.value)
  }
  const shut = () => { open.value = false }
  function toggle(e) { if (blocked()) return; if (!open.value) takeMenuTurn(shut); open.value = !open.value; pos.ready = false; if (open.value) void (openedByKey(e) ? enter() : place()) }
  function pick(it) { if (!canPick(it)) return; open.value = false; emit('pick', it.key) }
  watch(open, on => { if (!on) leaveMenu(pop.value, btn.value) })
  const onDoc = e => { if (open.value && !btn.value?.contains(e.target) && !pop.value?.contains(e.target)) open.value = false }
  const onKey = e => {
    if (!open.value) return
    if (e.key === 'Escape' && focusBack) btn.value?.focus()
    menuKeydown(e, { menu: pop.value, opener: btn.value, shut })
  }
  onMounted(() => { document.addEventListener('mousedown', onDoc, true); window.addEventListener('keydown', onKey); window.addEventListener('resize', place) })
  onBeforeUnmount(() => { document.removeEventListener('mousedown', onDoc, true); window.removeEventListener('keydown', onKey); window.removeEventListener('resize', place) })
  return { open, btn, pop, pos, toggle, pick }
}
const BELOW_LEFT = r => ({ x: r.left, y: r.bottom + 2 })     // 大按鈕：貼在按鈕左下
const BELOW_RIGHT = r => ({ x: r.right, y: r.bottom + 4 })   // 圓鈕：貼在按鈕右下

export const OpsMenuButton = {
  name: 'OpsMenuButton',
  props: {
    items: { type: Array, default: () => [] }, disabled: { type: Boolean, default: false }, reason: { type: String, default: '' },
    slotKey: { type: String, default: 'manage' }, label: { type: String, default: '管理' }, icon: { type: String, default: '../../img/ab-more.svg' }, tip: { type: String, default: MANAGE_TIP },
  },
  emits: ['pick'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const { open, btn, pop, pos, toggle, pick } = usePopover({ emit, anchorOf: BELOW_LEFT, blocked: () => props.disabled })
    const view = computed(() => sharedWhy(props.items))
    return { open, btn, pop, pos, toggle, pick, view }
  },
  template: `
<div class="ab-wrap">
  <button class="abtn" type="button" ref="btn" :data-slot="slotKey" :class="{ on: open }" :aria-disabled="disabled ? 'true' : null" aria-haspopup="true" :aria-expanded="open" :aria-label="label" :title="disabled ? reason : tip" @click="toggle">
    <img :src="icon" alt="" width="32" height="32"><span class="ab-name">{{ label }} ▾</span>
  </button>
  <teleport to="body">
    <ul class="ab-menu ab-ops" v-if="open" ref="pop" role="menu" :style="{ left: pos.x + 'px', top: pos.y + 'px', visibility: pos.ready ? 'visible' : 'hidden' }">
      <li class="menu-note menu-shared" v-for="n in view.notes" :key="n" role="note">{{ n }}</li>
      <template v-for="it in view.rows" :key="it.key"><li class="ab-sep" v-if="it.sep" role="separator"></li><li><button type="button" role="menuitem" :class="{ off: it.ok === false }" :aria-disabled="it.ok === false ? 'true' : 'false'" :aria-describedby="it.ok === false ? 'ops-why-' + it.key : null" :title="it.ok === false ? it.reason : ''" @click="pick(it)"><span class="mi-t">{{ it.label }}</span><small class="asn-why" v-if="it.ok === false && it.why" :id="'ops-why-' + it.key">{{ it.why }}</small><small class="ab-idle" v-else-if="it.note">{{ it.note }}</small></button></li></template>
    </ul>
  </teleport>
</div>`,
}

export const MoreMenuButton = {
  name: 'MoreMenuButton',
  components: { LineIcon },
  props: { items: { type: Array, default: () => [] }, label: { type: String, default: '更多' } },
  emits: ['pick'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const { open, btn, pop, pos, toggle, pick } = usePopover({ emit, anchorOf: BELOW_RIGHT })
    const view = computed(() => sharedWhy(props.items))
    return { open, btn, pop, pos, toggle, pick, view, iconOf: itemIcon, iconDanger: it => isDangerItem(it) }
  },
  template: `
<div class="mbar-more">
  <button class="mbtn" type="button" ref="btn" data-slot="more" :class="{ on: open }" aria-haspopup="true" :aria-expanded="open" :aria-label="label" :title="label" @click="toggle">
    <line-icon name="more"></line-icon>
  </button>
  <teleport to="body">
    <ul class="ab-menu ab-ops more-menu" v-if="open" ref="pop" role="menu" :style="{ left: pos.x + 'px', top: pos.y + 'px', visibility: pos.ready ? 'visible' : 'hidden' }">
      <li class="menu-note menu-shared" v-for="n in view.notes" :key="n" role="note">{{ n }}</li>
      <template v-for="it in view.rows" :key="it.key"><li class="ab-sep" v-if="it.sep" role="separator"></li><li><button type="button" role="menuitem" :class="{ off: it.ok === false }" :aria-disabled="it.ok === false ? 'true' : 'false'" :aria-describedby="it.ok === false ? 'more-why-' + it.key : null" :title="it.ok === false ? it.reason : ''" @click="pick(it)"><line-icon class="mi-ic" :class="{ danger: iconDanger(it) }" :name="iconOf(it)" :size="18"></line-icon><span class="mi-t">{{ it.label }}</span><small class="asn-why" v-if="it.ok === false && it.why" :id="'more-why-' + it.key">{{ it.why }}</small><small class="ab-idle" v-else-if="it.note">{{ it.note }}</small></button></li></template>
    </ul>
  </teleport>
</div>`,
}

/**
 * 群組頂端的「N 人離線」（#1460，現代外觀）：放在一對一時「看終端」的位置；點開列出是哪幾位離線（只是名單，不能點選）。
 * 彈出框的外觀、定位與「更多」選單同一套（搬到 body、position:fixed），Esc 或點外面都會關。
 */
export const OfflineMenuButton = {
  name: 'OfflineMenuButton',
  props: { names: { type: Array, default: () => [] } },
  emits: ['pick'],
  setup(props, { emit }) {
    const { computed, watch } = globalThis.Vue
    // 點名單裡的人（#1515）：先收起名單，再交給上層跳到跟他的一對一（不在夥伴名單的由上層說明）；沒有 key 的（不在名單）點了不送出
    const { open, btn, pop, pos, toggle, pick } = usePopover({ emit, anchorOf: BELOW_RIGHT, canPick: it => Boolean(it?.key), focusBack: true })
    const view = computed(() => offlineView(props.names))
    watch(view, v => { if (!v) open.value = false })
    return { open, btn, pop, pos, toggle, view, pick }
  },
  template: `
<div class="mbar-offline" v-if="view">
  <button class="mbtn mbtn-offline" type="button" ref="btn" data-slot="offline" :class="{ on: open }" aria-haspopup="true" :aria-expanded="open" :aria-label="view.aria" :title="view.title" @click="toggle">{{ view.label }}</button>
  <teleport to="body">
    <ul class="ab-menu ab-ops more-menu offline-menu" v-if="open" ref="pop" role="group" :aria-label="view.menu" :style="{ left: pos.x + 'px', top: pos.y + 'px', visibility: pos.ready ? 'visible' : 'hidden' }">
      <li class="menu-note" v-for="it in view.items" :key="it.key || it.label" :class="{ 'mem-pick': it.key }" :role="it.key ? 'button' : null" :tabindex="it.key ? 0 : null" :aria-label="it.key ? '開啟和 ' + it.label + ' 的對話' : null" @click="pick(it)" @keydown.enter.prevent="pick(it)" @keydown.space.prevent="pick(it)">{{ it.label }}</li>
    </ul>
  </teleport>
</div>`,
}

export const OPS_RETRY_BASE_MS = 5_000
export const OPS_RETRY_MAX_MS = 5 * 60_000
export const opsRetryDelay = attempt => Math.min(OPS_RETRY_MAX_MS, OPS_RETRY_BASE_MS * 2 ** Math.max(0, attempt))

export function createOpsRetry({ run, screen = null, network = null, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let attempt = 0, timer = null, pending = false, stopped = false
  const online = () => !network || network.online()
  const visible = () => !screen || screen.visible()
  const clear = () => { if (timer !== null) { clearTimer(timer); timer = null } }
  const arm = ms => { clear(); timer = setTimer(() => { timer = null; void fire() }, ms) }
  async function fire() {
    if (stopped || !pending) return
    await screen?.refresh?.()
    if (stopped || !pending) return
    if (!visible()) return
    if (!online()) { arm(OPS_RETRY_MAX_MS); return }
    pending = false
    run()
  }
  const wake = () => { if (!stopped && pending && visible() && online()) { clear(); pending = false; run() } }
  const offs = []
  if (screen?.onVisibility) offs.push(screen.onVisibility(wake))
  if (screen?.onFocus) offs.push(screen.onFocus(wake))
  if (network?.onOnline) offs.push(network.onOnline(wake))
  return {
    fail() {
      if (stopped) return
      pending = true
      arm(online() ? opsRetryDelay(attempt) : OPS_RETRY_MAX_MS)
      attempt++
    },
    ok() { attempt = 0; pending = false; clear() },
    stop() { stopped = true; pending = false; clear(); for (const off of offs) if (typeof off === 'function') off() },
  }
}

const CALL_TIP = '語音通話：用說的跟這位夥伴對話，回信會念出來（再按掛斷）'
const MODEL_TIP = '切換這個代理使用的模型'
const TASKS_TIP = '看這個代理正在跑的背景工作'
const WAKE_TIP = '叫醒這個夥伴，接回原本的對話'

export const ActionBar = {
  name: 'ActionBar',
  components: { AsnButton, AsnDialog, TakeoverDialog, PartnerOpDialog, PartnerOpStrip, OpsMenuButton, MoreMenuButton, OfflineMenuButton, AsnAvatar, AsnNote, AsnStatus, LineIcon },
  props: {
    opSlot: { type: Object, default: null },
    opLine: { type: Boolean, default: false },
    friend: { type: Object, default: null },
    selfNode: { type: String, default: '' },
    api: { type: Object, default: null },
    active: { type: Boolean, default: true },
    callable: { type: Boolean, default: false },
    ops: { type: Array, default: () => [] },
    group: { type: Array, default: () => [] },
    blocked: { type: Object, default: null },
    piModelsFor: { type: Function, default: null },
    avatar: { type: String, default: '' },
    skin: { type: String, default: '' },
    showBack: { type: Boolean, default: false },
    phone: { type: Boolean, default: false },
    term: { type: Object, default: null },
    screen: { type: Object, default: null },
    network: { type: Object, default: null },
  },
  emits: ['call', 'ops', 'term', 'back', 'member', 'launch-new', 'op-note', 'op-record'],
  setup(props, { emit }) {
    const { ref, computed, nextTick, reactive, watch, onMounted, onBeforeUnmount } = globalThis.Vue
    const { tell } = usePaneTell()
    const model = reactive({ open: false, state: 'none', reason: '', current: '', items: [], st: null })
    const subs = reactive({ open: false, q: null })
    const tasks = reactive({ open: false, q: null, loading: false })
    const dlg = reactive({ open: false, target: null, busy: false, error: '', manual: '', done: '', copied: false })
    const root = ref(null)
    const opsCtx = reactive(initialOpsCtx())
    const opDlg = reactive({ open: false, item: null })
    const opRun = reactive({ runs: {} })
    const opRunner = createOpRunner({ api: props.api, state: opRun, selfNode: () => props.selfNode, flights: pageFlights, onRecord: e => emit('op-record', e), failInBar: () => props.opLine === true && props.active !== false && Boolean(root.value) })
    const onOpRun = opRunner.onRun(() => props.friend)
    if (props.opLine) {
      const note = computed(() => opLineNote(runFor(opRun.runs, props.friend?.id)))
      watch([note, () => props.friend?.id], () => emit('op-note', { friendId: props.friend?.id ?? '', b: note.value, hold: () => opRunner.hold(props.friend?.id), release: () => opRunner.release(props.friend?.id) }), { immediate: true })
      onBeforeUnmount(() => emit('op-note', null))
    }
    const onLaunchNew = () => { opDlg.open = false; emit('launch-new', { node: props.friend?.node || '' }) }
    const engine = computed(() => friendEngine(props.friend))
    const name = computed(() => props.friend?.agent || props.friend?.nick || '')
    const isRoom = computed(() => props.friend?.room === true)
    const subView = computed(() => subagentView(subs.q))
    const taskList = computed(() => taskView(tasks.q, slot.value.tasks.count, slot.value.tasks.idle))
    const lite = computed(() => Boolean(props.blocked))
    const headWake = computed(() => headCallView(props.friend, opsCtx).kind === 'wake')
    const opsAll = computed(() => (lite.value ? props.ops.map(i => ({ ...i, ok: true, reason: '' })) : props.api && !isRoom.value ? managePanelItems(props.friend, opsCtx, props.ops) : props.ops.map(i => ({ ...i, ok: true, reason: '' }))))
    const takeover = createTakeoverLook({ api: props.api, friend: () => props.friend, selfNode: () => props.selfNode, active: () => props.active })
    const takeoverDlg = reactive({ open: false, friendId: '', partnerId: '', name: '' })
    function openTakeover() {
      if (!slot.value.window.ok) { void takeover.refresh(); return }
      Object.assign(takeoverDlg, { open: true, friendId: props.friend.id, partnerId: props.friend.partnerId, name: name.value })
    }
    function onTakenOver(r) {
      emit('op-record', { friendId: takeoverDlg.friendId, op: 'takeover', text: r.text, tone: 'ok', key: 'op', look: 'event' })
      void takeover.refresh()
    }
    const slotList = computed(() => barSlots(props.friend, {
      selfNode: props.selfNode, api: Boolean(props.api), callable: props.callable, phone: props.phone, termRemote: props.term?.remote === true,
      subagents: Boolean(props.api?.subagentsQuery), tasks: Boolean(props.api?.tasksQuery), subLabel: subView.value.label, ops: opsCtx, manageCount: opsAll.value.length,
      takeover: takeover.look.value, term: !lite.value && props.term?.ready === true, termStuck: props.term?.ready === true && props.term?.stuck === true, termLabel: props.term?.label || '', termWaiting: props.term?.waiting === true, termNote: props.term?.note || '', termWhy: lite.value ? '' : props.term?.why || '',
    }).map(s => (props.blocked?.[s.key] ? { ...s, ok: false, reason: props.blocked[s.key], wake: false, takeover: false, ...(s.key === 'tasks' ? { count: 0, idle: 0 } : {}) } : s)))
    const slot = computed(() => Object.fromEntries(slotList.value.map(s => [s.key, s])))
    const viewEntry = computed(() => Boolean(slot.value.window.term || slot.value.window.termOff))
    const showBar = computed(() => Boolean(props.api) || viewEntry.value || opsAll.value.length > 0 || (isRoom.value && props.group.length > 0))
    const showGroup = computed(() => isRoom.value && props.group.length > 0)
    const groupAll = computed(() => props.group.map(i => ({ ok: true, reason: '', ...i })))
    const pickGroup = key => emit('ops', key)
    const showSubs = computed(() => slot.value.subs.ok)
    const plate = computed(() => nameplateView(props.friend))
    const offlineNames = computed(() => (isRoom.value ? roomHeadList(props.friend) : []))
    const termReady = computed(() => !lite.value && slot.value.window?.term === true)
    const moreItems = computed(() => (lite.value || !props.api || !props.friend
      ? (isRoom.value ? groupAll.value : opsAll.value)
      : moreMenuItems(props.friend, { ops: opsCtx, selfNode: props.selfNode, slots: slot.value, subLabel: subView.value.label })))
    function pickMore(key) {
      if (MORE_OWN_KEYS.includes(key)) {
        if (key === 'call') startCall()
        else if (key === 'subs') toggleSubs()
        else if (key === 'tasks') onTasks()
        else if (key === 'takeover') openTakeover()
        else onModel()
        return
      }
      void pickOps(key)
    }
    const termOn = computed(() => props.term?.on === true)
    const termTip = computed(() => (slot.value.window.takeover ? TAKEOVER_TIP : termOn.value ? TERM_BACK_TIP : props.term?.tip || TERM_TIP))
    const termBtn = computed(() => termButtonView(termOn.value, props.term?.label || ''))
    const switcher = computed(() => (props.api ? createModelSwitcher({ transport: props.api, log: m => console.info('[ASN]', m) }) : null))
    const dlgText = computed(() => confirmText(name.value, model.current, dlg.target?.label ?? '', { ownWindow: Boolean(model.st?.raw?.ownWindow), viaPlugin: Boolean(model.st?.raw?.viaPlugin) }))
    const piModels = computed(() => {
      const f = props.friend
      if (!f || !props.api) return null
      return f.node === props.selfNode ? (props.api.piModels ?? null) : (props.piModelsFor?.(f.node) ?? null)
    })

    function onWindow() {
      if (slot.value.window.wake) { void pickOps('p:resume'); return }
      if (slot.value.window.takeover) { openTakeover(); return }
      if (slot.value.window.term) emit('term')
      else if (slot.value.window.termOff) emit('term')
    }
    let subTimer = null
    async function loadSubs() {
      const f = props.friend
      if (!props.active || !showSubs.value || !f.partnerId) return
      try {
        const q = await withTimeout(props.api.subagentsQuery({ partner_id: f.partnerId }), CONSOLE_QUERY_TIMEOUT_MS)
        if (sameFriend(props.friend, f)) subs.q = q ?? subs.q ?? { known: false }
      } catch (e) { console.info('[ASN] 子代理查詢', e.message) }
    }
    const opsRetry = createOpsRetry({ run: () => { if (props.friend) void loadOps() }, screen: props.screen, network: props.network })
    async function loadOps() {
      const f = props.friend
      if (lite.value || !props.api || !f || f.room === true) return
      const ctx = await loadOpsContext(props.api, props.selfNode)
      if (!sameFriend(props.friend, f)) return
      Object.assign(opsCtx, ctx)
      if (ctx.signedIn === null || !ctx.loaded) opsRetry.fail()
      else opsRetry.ok()
    }
    async function pickOps(key) {
      if (!key.startsWith('p:')) { emit('ops', key); return }
      const wakeItem = slot.value.window   // 喚醒不在「管理」選單裡（在第 2 格），可不可以按看第 2 格
      const it = key === 'p:resume' ? (wakeItem.wake ? wakeItem : null) : opsAll.value.find(i => i.key === key)
      if (!it?.ok) return   // 反灰的項目：點了什麼都不做
      const op = key.slice(2)
      if (op === 'archive' || op === 'unarchive') {
        const r = await runArchive(props.api, props.friend, op === 'archive')
        if (r.ok) tell('archive_done', { text: archiveResultText(props.friend, r) })
        else tell('archive_failed', { text: archiveResultText(props.friend, r) })
        return
      }
      Object.assign(opDlg, { open: true, item: { key: op, ok: true, reason: '' } })
    }
    const canRestart = computed(() => Boolean(!lite.value && !isRoom.value && props.api && opsAll.value.find(i => i.key === 'p:restart')?.ok))
    function restartPartner() { if (canRestart.value) void pickOps('p:restart') }
    const canHandover = computed(() => Boolean(!lite.value && !isRoom.value && props.api && opsAll.value.find(i => i.key === 'p:handover')?.ok))
    const startHandover = () => void pickOps('p:handover')
    function stopSubs() { if (subTimer) { clearInterval(subTimer); subTimer = null } }
    function startSubs() {
      stopSubs()
      subs.q = null
      if (!showSubs.value) return
      void loadSubs()
      subTimer = setInterval(() => { if (props.active) void loadSubs() }, SUBAGENT_POLL_MS)
    }
    const shutMenus = () => { model.open = false; subs.open = false; tasks.open = false }
    function toggleSubs() { if (!slot.value.subs.ok) return; takeMenuTurn(shutMenus); subs.open = !subs.open; model.open = false; tasks.open = false; if (subs.open) void loadSubs() }
    const inlineMenu = () => root.value?.querySelector('.ab-wrap > .ab-menu') ?? null
    const inlineOpener = () => inlineMenu()?.parentElement.querySelector('.abtn') ?? null
    function onModel(e) {
      if (!slot.value.model.ok) return
      if (props.phone || modelViaPartnerOp(props.friend, props.selfNode)) { model.open = false; subs.open = false; Object.assign(opDlg, { open: true, item: { key: 'model', ok: true, reason: '' } }); return }
      void toggleModelMenu(openedByKey(e))
    }
    async function toggleModelMenu(byKey) {
      takeMenuTurn(shutMenus)
      subs.open = false; tasks.open = false
      if (model.open) { model.open = false; return }
      model.open = true
      model.state = 'checking'
      const st = await switcher.value.query(props.friend?.partnerId)
      Object.assign(model, { state: st.state, reason: st.reason, current: st.current, items: st.items, st })
      if (!byKey) return
      await nextTick()
      if (model.open && hasFocus(inlineOpener())) focusMenu(inlineMenu())
    }
    function pick(item) {
      if (item.disabled || item.checked || !model.st) return
      leaveMenu(inlineMenu(), inlineOpener())
      Object.assign(dlg, { open: true, target: item, busy: false, error: '', manual: '', done: '', copied: false })
      model.open = false
    }
    const closeDlg = () => closeUnlessBusy(dlg)
    bindSwitchAsk(watch, dlg, () => props.friend)
    async function submit() {
      const friendId = props.friend?.id, friendName = name.value, st = model.st, targetId = dlg.target.id
      await submitSwitch(dlg, () => switcher.value.run(st, targetId), r => emit('op-record', { friendId, ...modelRecord(friendName, r) }))
    }
    const copyManual = () => copyManualCommand(dlg)
    function startCall() { if (slot.value.call.ok) emit('call') }
    // 工作項目：打開時向本機查一次列表（狀態檔隨每輪結束更新，打開當下讀就夠）；反灰時點了什麼都不做
    async function loadTasks() {
      const f = props.friend
      if (!f?.partnerId) return
      tasks.loading = true
      try {
        const q = await withTimeout(props.api.tasksQuery({ partner_id: f.partnerId }), CONSOLE_QUERY_TIMEOUT_MS)
        if (sameFriend(props.friend, f)) tasks.q = q
      } catch (e) { console.info('[ASN] 背景工作查詢', e.message) } finally { tasks.loading = false }
    }
    function onTasks() {
      if (!slot.value.tasks.ok) return
      takeMenuTurn(shutMenus)
      model.open = false; subs.open = false
      tasks.open = !tasks.open
      if (tasks.open) { tasks.q = null; void loadTasks() }
    }
    const menuOpen = () => model.open || subs.open || tasks.open
    const onDoc = e => { if (menuOpen() && root.value && !root.value.contains(e.target)) shutMenus() }
    const onMenuKey = e => { if (menuOpen()) menuKeydown(e, { menu: inlineMenu(), opener: inlineOpener(), shut: shutMenus }) }
    onMounted(() => { document.addEventListener('mousedown', onDoc, true); window.addEventListener('keydown', onMenuKey); startSubs(); void loadOps() })
    onBeforeUnmount(() => { document.removeEventListener('mousedown', onDoc, true); window.removeEventListener('keydown', onMenuKey); stopSubs(); opsRetry.stop() })
    watch(() => props.active, a => { if (a) { void loadSubs(); void loadOps() } })
    watch(() => props.friend?.id, () => { model.open = false; subs.open = false; tasks.open = false; tasks.q = null; opDlg.open = false; opsRetry.ok(); startSubs(); void loadOps() })
    watch(() => props.friend?.status, () => { void loadOps() })
    watch(showSubs, () => startSubs())
    watch(() => slot.value.tasks.ok, ok => { if (!ok) tasks.open = false })
    return { canRestart, restartPartner, viewEntry, canHandover, startHandover, takeoverDlg, onTakenOver, headWake, onLaunchNew, root, plate, offlineNames, termReady, moreItems, pickMore, onWindow, termOn, termTip, termBtn, isRoom, showBar, showGroup, groupAll, pickGroup, onTasks, tasks, taskList, TASKS_TIP, slot, opsAll, pickOps, opRun, opRunner, onOpRun, opDlg, piModels, startCall, model, subs, subView, toggleSubs, onModel, dlg, dlgText, ACP_LABEL, TERM_BTN_TERM, pick, closeDlg, submit, copyManual, CALL_TIP, MODEL_TIP, WAKE_TIP }
  },
  template: `
<div class="actionbar" ref="root" v-if="showBar" role="toolbar" aria-label="代理功能列">
  <button class="abtn" type="button" data-slot="call" v-if="!isRoom && api" :aria-disabled="slot.call.ok ? null : 'true'" aria-label="通話" :title="slot.call.ok ? CALL_TIP : slot.call.reason" @click="startCall">
    <img src="../../img/ab-call.svg" alt="" width="32" height="32"><span class="ab-name">通話</span>
  </button>
  <button class="abtn" type="button" data-slot="window" :class="{ on: slot.window.term && termOn }" :aria-pressed="slot.window.term ? String(termOn) : null" v-if="!isRoom && (api || viewEntry)" :aria-disabled="slot.window.ok ? null : 'true'" :aria-label="slot.window.term ? termBtn.label : slot.window.label" :title="slot.window.ok ? (slot.window.wake ? WAKE_TIP : termTip) : slot.window.reason" @click="onWindow">
    <img :src="slot.window.wake ? '../../img/ab-wake.svg' : slot.window.term ? termBtn.icon : slot.window.label === ACP_LABEL ? '../../img/ab-window.svg' : TERM_BTN_TERM.icon" alt="" width="32" height="32"><span class="ab-name">{{ slot.window.term ? termBtn.label : slot.window.label }}</span>
  </button>
  <template v-if="!isRoom && api">
    <div class="ab-wrap">
      <button class="abtn" type="button" data-slot="model" :class="{ on: model.open }" :aria-disabled="slot.model.ok ? null : 'true'" aria-haspopup="true" :aria-expanded="model.open" aria-label="切換模型" :title="slot.model.ok ? MODEL_TIP : slot.model.reason" @click="onModel">
        <img src="../../img/ab-model.svg" alt="" width="32" height="32"><span class="ab-name">切換模型 ▾</span>
      </button>
      <ul class="ab-menu" v-if="model.open" role="menu">
        <li class="menu-note" v-if="model.state === 'checking'">檢查中…</li>
        <template v-else>
          <li class="menu-note" v-if="model.state === 'none'">{{ model.reason }}</li>
          <template v-else>
            <li class="menu-note">目前：{{ model.current }}</li>
            <li v-for="m in model.items" :key="m.id"><button type="button" role="menuitemradio" :aria-checked="m.checked" :disabled="m.disabled" @click="pick(m)">{{ m.checked ? '✓ ' : '　' }}{{ m.label }}</button></li>
            <li class="menu-note" v-if="model.reason">{{ model.reason }}</li>
          </template>
        </template>
      </ul>
    </div>
    <div class="ab-wrap">
      <button class="abtn" type="button" data-slot="subs" :class="{ on: subs.open }" :aria-disabled="slot.subs.ok ? null : 'true'" aria-haspopup="true" :aria-expanded="subs.open" :aria-label="slot.subs.label" :title="slot.subs.ok ? subView.tip : slot.subs.reason" @click="toggleSubs">
        <img src="../../img/ab-agent.svg" alt="" width="32" height="32"><span class="ab-name">{{ slot.subs.label }} ▾</span>
      </button>
      <ul class="ab-menu ab-subs" v-if="subs.open" role="menu">
        <li class="menu-note" v-if="!subView.count">{{ subView.empty }}</li>
        <li class="ab-sub" v-for="it in subView.items" :key="it.id" role="menuitem"><span class="ab-sub-text">{{ it.text }}</span><span class="ab-sub-kind" v-if="it.kind">{{ it.kind }}</span></li>
        <li class="menu-note" v-if="subView.more">還有 {{ subView.more }} 個沒列出</li>
      </ul>
    </div>
    <div class="ab-wrap">
      <button class="abtn" type="button" data-slot="tasks" :class="{ on: tasks.open }" :aria-disabled="slot.tasks.ok ? null : 'true'" aria-haspopup="true" :aria-expanded="tasks.open" aria-label="工作項目" :title="slot.tasks.ok ? TASKS_TIP : slot.tasks.reason" @click="onTasks">
        <span class="ab-icon"><img src="../../img/ab-tasks.svg" alt="" width="32" height="32"><span class="ab-badge" v-if="slot.tasks.count > 0" :aria-label="'正在跑 ' + slot.tasks.count + ' 件'">{{ slot.tasks.count }}</span></span><span class="ab-name">工作項目 ▾<small class="ab-idle" v-if="slot.tasks.idle > 0" :aria-label="'閒置 ' + slot.tasks.idle + ' 件'">閒置 {{ slot.tasks.idle }}</small></span>
      </button>
      <ul class="ab-menu ab-subs ab-tasks" v-if="tasks.open" role="menu">
        <li class="menu-note" v-if="tasks.loading && !tasks.q">檢查中…</li>
        <template v-else>
          <li class="menu-note" v-if="!taskList.items.length && !taskList.more && !taskList.idle.length && !taskList.idleMore">{{ taskList.empty }}</li>
          <li class="ab-sub" v-for="it in taskList.items" :key="it.id" role="menuitem"><span class="ab-sub-text">{{ it.text }}</span><span class="ab-sub-kind" v-if="it.kind">{{ it.kind }}</span></li>
          <li class="menu-note" v-if="taskList.more">還有 {{ taskList.more }} 件沒列出</li>
          <template v-if="taskList.idle.length || taskList.idleMore">
            <li class="menu-note ab-idle-head" role="presentation">{{ taskList.idleTitle }}</li>
            <li class="ab-sub ab-sub-idle" v-for="it in taskList.idle" :key="'idle-' + it.id" role="menuitem"><span class="ab-sub-text">{{ it.text }}</span><span class="ab-sub-kind">{{ taskList.idleTag }}</span></li>
            <li class="menu-note" v-if="taskList.idleMore">還有 {{ taskList.idleMore }} 件閒置沒列出</li>
          </template>
        </template>
      </ul>
    </div>
  </template>
  <takeover-dialog v-if="takeoverDlg.open" :api="api" :partner-id="takeoverDlg.partnerId" :name="takeoverDlg.name" @close="takeoverDlg.open = false" @done="onTakenOver"></takeover-dialog>
  <partner-op-dialog v-if="opDlg.open" :friend="friend" :op="opDlg.item.key" :item="opDlg.item" :api="api" :self-node="selfNode" :pi-models="piModels" @close="opDlg.open = false" @run="onOpRun" @launch-new="onLaunchNew"></partner-op-dialog>
  <teleport :to="opSlot" :disabled="!opSlot" v-if="!opLine"><partner-op-strip :runner="opRunner" :runs="opRun.runs" :only="friend && friend.id"></partner-op-strip></teleport>
  <ops-menu-button v-if="showGroup" slot-key="group" label="群組" icon="../../img/ab-group.svg" tip="邀請、加 AI、成員與設定" :items="groupAll" @pick="pickGroup"></ops-menu-button>
  <ops-menu-button v-if="(!isRoom && api) || opsAll.length" :items="opsAll" :disabled="!isRoom && !slot.manage.ok" :reason="slot.manage.reason" @pick="pickOps"></ops-menu-button>
  <asn-dialog v-if="dlg.open" :title="dlgText.title" @close="closeDlg">
    <asn-note class="keep-lines" v-if="!dlg.done">{{ dlgText.lead }}</asn-note>
    <ul class="model-points" v-if="!dlg.done && !dlg.error"><li v-for="p in dlgText.points" :key="p">{{ p }}</li></ul>
    <asn-status class="keep-lines" kind="busy" v-if="dlg.busy" :text="dlgText.busy"></asn-status>
    <asn-status class="keep-lines" kind="ok" v-if="dlg.done" :text="dlg.done"></asn-status>
    <asn-status class="keep-lines" kind="fail" v-if="dlg.error" :text="dlg.error"></asn-status>
    <div v-if="dlg.manual">
      <asn-note class="keep-lines">可以把下面這行貼到終端機，手動接續對話：</asn-note>
      <textarea class="model-manual" readonly rows="3" :value="dlg.manual" aria-label="手動重開指令"></textarea>
    </div>
    <div class="partner-actions">
      <asn-button v-if="dlg.manual" @click="copyManual">{{ dlg.copied ? '已複製' : '複製指令' }}</asn-button>
      <asn-button :disabled="dlg.busy" @click="closeDlg">{{ dlg.done || dlg.error ? '關閉' : dlgText.cancel }}</asn-button>
      <asn-button level="primary" v-if="!dlg.done && !dlg.error" :disabled="dlg.busy" @click="submit">{{ dlgText.ok }}</asn-button>
    </div>
  </asn-dialog>
</div>
<div class="mbar" v-if="showBar" role="toolbar" aria-label="對話標頭">
  <button class="mbar-back" type="button" v-if="skin === 'line' && showBack" aria-label="返回名單" title="返回名單" @click="$emit('back')"><line-icon name="back" :size="22"></line-icon></button>
  <div class="mbar-plate" :class="{ 'is-offline': plate.offline, 'is-room': plate.room }" role="group" :aria-label="plate.aria">
    <asn-avatar class="mbar-av" v-if="!plate.room" :src="avatar" :friend="friend" :status="friend.status" :hue="friend.hue"></asn-avatar>
    <span class="mbar-av mbar-room" v-else aria-hidden="true">{{ plate.initial }}</span>
    <b class="mbar-name">{{ plate.name }}</b>
    <small class="mbar-sub" v-if="plate.sub"><template v-if="skin === 'line' && plate.busy">{{ plate.machine }}{{ plate.machine ? '・' : '' }}<span class="l-busy">{{ plate.state }}</span></template><template v-else>{{ plate.sub }}</template></small>
    <small class="mbar-count" v-if="skin === 'line' && isRoom && friend.psm">{{ friend.psm }}</small>
  </div>
  <div class="mbar-acts">
    <button class="mbtn" type="button" data-slot="term" v-if="termReady || slot.window.termOff" :class="{ on: termOn }" :aria-pressed="termReady ? String(termOn) : null" :aria-disabled="termReady ? null : 'true'" :aria-label="termBtn.label" :title="termReady ? termTip : slot.window.reason" @click="onWindow">
      <line-icon :name="termOn ? 'msg' : 'term'"></line-icon>
    </button>
    <offline-menu-button v-if="isRoom" :names="offlineNames" @pick="k => $emit('member', k)"></offline-menu-button>
    <button class="mbtn mbtn-call" type="button" v-if="skin === 'line' && !isRoom && api && callable && !headWake" data-slot="line-call" :aria-disabled="slot.call.ok ? null : 'true'" aria-label="通話" :title="slot.call.ok ? CALL_TIP : slot.call.reason" @click="startCall"><line-icon name="call"></line-icon></button>
    <button class="mbtn mbtn-call mbtn-wake" type="button" v-if="skin === 'line' && !isRoom && api && headWake" data-slot="line-wake" aria-label="喚醒" title="喚醒" @click="pickOps('p:resume')"><line-icon name="wake"></line-icon></button>
    <more-menu-button v-if="moreItems.length" :items="moreItems" @pick="pickMore"></more-menu-button>
  </div>
</div>`,
}
