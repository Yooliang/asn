import { PRIVACY_NOTE, createGroupApi, groupErrorText, speakerAvatarSeed } from '../rooms/groups.mjs'
import { autoAvatarDataUrl } from '../avatar/avatar.mjs'
import { createGroupFlow } from '../rooms/group-flow.mjs'
import { InvitePreview } from '../rooms/invite-preview.mjs'
import { ROOM_LOAD_FAIL_TEXT, ROOM_POLL_MS, roomChatId, roomErrorText, roomIdOf, roomItems, roomPseudoFriend } from '../mobile/mobile-rooms.mjs'
import { createRoomHub } from '../rooms/room-hub.mjs'
import { createLedgerGate } from '../link/ledger-gate.mjs'
import { createMemoryLedger } from '../link/ledger-memory.mjs'
import { createPostText, createUnsent } from '../chat/unsent.mjs'
import { recallCards } from '../rooms/card-submit.mjs'
import { createPacedQuery, soonerAfterFails } from '../core/paced-query.mjs'
import { createSendAttachTo } from '../photo/attach-send.mjs'
import { messageText } from '../notice/notify.mjs'
import { NARROW_CHAT_PANE_PROPS } from '../roster/narrow-chat-view.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { AsnRosterRow } from '../../parts/roster-row.mjs'
import { AsnRoomCards, ROOM_CARDS_TEXT, cardWarn, roomCardRows, withCardNotes } from '../rooms/room-cards.mjs'
import { AsnToggle } from '../../parts/setting-parts.mjs'
import { canRetry, LIFF_TEXT } from './liff-login.mjs'
import { LIFF_UNUSABLE_CODE } from './liff-host.mjs'
import { t } from '../i18n/t.mjs'
import { liffPath } from './liff-route.mjs'

export const LIFF_TITLE = Object.freeze({ invite: '加入群組', list: '協作群組', signup: '建立 ASN 帳號' })
export const PRIVACY_POLICY_URL = 'https://myasn.app/privacy'
export const LIFF_CONSENT_TEXT = Object.freeze({
  lead: '第一次使用 ASN，要先建立帳號。',
  agree: '我同意 ASN 的隱私權政策',
  policy: '看隱私權政策全文',
  create: '建立帳號',
  join: '加入群組',
  creating: '建立中…',
})
export const consentLead = p => (p?.room ? `${p.inviter || '對方'} 邀請你加入群組「${p.room}」。` : `${p?.inviter || '對方'} 邀請你加入一個新群組。`)
export const LIFF_LIST_EMPTY = '還沒有加入任何協作群組'
export const LIFF_LIST_FAIL = '讀不到協作群組'
export const LIFF_JOINED_FAIL = '已經加入群組，但現在讀不到，讀到就會自動打開'
export const LIFF_LEFT_TAG = '已移出'
export const LIFF_ROOM_POLL_MS = ROOM_POLL_MS
export const LIFF_ROOM_TICK_MS = 10_000
export const LIFF_WAKE_SAME_MS = 1000
export const LIFF_JOIN_SAME_MS = 100
export const LIFF_PANE_PROPS = Object.freeze({ ...NARROW_CHAT_PANE_PROPS, enterSends: false, active: false, usageBar: false, placeholder: ROOM_CARDS_TEXT.hint })
export const LIFF_DEAD_INVITE = Object.freeze(['invalid_invite', 'invite_used', 'invite_expired', 'invite_revoked', 'not_found'])

export const leftRows = list => roomItems(list).filter(r => r.id).map(r => ({ id: r.id, name: r.name }))

const DEAD_TEXT = new Set(LIFF_DEAD_INVITE.map(code => groupErrorText(code)))
export const deadInvite = e => e != null && DEAD_TEXT.has(groupErrorText(e))

const SHOWN = Object.freeze({ visible: () => true })
const LIFF_READ_CMD = 'relay_room_read'
export const LIFF_QUIET_BELLS = Object.freeze(['mail', 'roster'])

export function createLiffApp({ hostCall, nav, login = null, reactive = x => x, log = console.warn, every = (fn, ms) => { const t = setInterval(fn, ms); t?.unref?.(); return t }, screen = SHOWN, now = () => Date.now(), photoApi = null, restart = () => {}, back = null, keep = null }) {
  const state = reactive({ page: 'loading', text: '', retry: false, leave: false, rooms: [], left: [], list: 'busy', room: '', bar: null, unsentAt: 0, chat: 'busy', chatText: '', consent: { route: null, agree: false, busy: false, lead: '' } })
  let needConsent = false
  let stuck = false
  let opening = 0
  const call = async (cmd, args) => {
    try { return await hostCall(cmd, args) } catch (e) {
      if (e?.code === LIFF_UNUSABLE_CODE) unusable(e.reason)
      throw e
    }
  }
  const base = createGroupApi(call)
  const inviteCall = (fn, shut) => async code => {
    const mine = opening
    try { return await fn(code) } catch (e) {
      const why = shut.find(k => groupErrorText(k) === groupErrorText(e))
      if ((why || deadInvite(e)) && mine === opening) gone(why)
      throw e
    }
  }
  const api = { ...base, invitePreview: inviteCall(base.invitePreview, ['room_closed', 'member_limit']), inviteAccept: inviteCall(base.inviteAccept, ['room_closed']) }
  const showUnusable = (text, { back = false, retry = false, leave = false } = {}) => {
    if (!back) { stuck = true; gate.forget() }
    state.page = 'unusable'
    state.text = text || LIFF_TEXT.unusable
    state.retry = retry
    state.leave = back && leave
  }
  const unusable = reason => showUnusable(LIFF_TEXT[reason], { retry: canRetry(reason) })
  const gone = (reason, leave = !needConsent) => showUnusable(LIFF_TEXT[reason], { back: true, retry: canRetry(reason), leave })
  let leftRaw = []
  const readErr = {}
  const hubCall = async (cmd, args) => {
    if (cmd !== LIFF_READ_CMD) return call(cmd, args)
    try {
      const r = await call(cmd, args)
      delete readErr[args?.room]
      return r
    } catch (e) {
      readErr[args?.room] = roomErrorText(e) || ROOM_LOAD_FAIL_TEXT
      throw e
    }
  }
  const gate = createLedgerGate({ ledger: createMemoryLedger() })
  const hub = createRoomHub({
    invoke: hubCall,
    readCmd: LIFF_READ_CMD,
    gate,
    groupApi: base,
    selfNode: '',
    windowName: '',
    photos: true,
    reactive,
    visible: id => state.page === 'room' && state.room === id && screen.visible(),
    onRooms: r => { leftRaw = r?.left_rooms },
    onFail: e => log('[ASN]', `LINE 入口讀不到群組清單：${String(e?.message ?? e)}`),
  })
  let running = null
  let loading = 0
  let again = false
  let missed = false
  let askedAt = -Infinity
  async function whole(run) {
    loading += 1
    try { return await run() } finally {
      loading -= 1
      askAgain()
    }
  }
  function askAgain() {
    if (!again || running || loading) return
    again = false
    if (screen.visible()) void refreshShown()
    else missed = true
  }
  const loadRooms = opts => whole(() => readRooms(opts))
  async function readRooms({ quiet = false } = {}) {
    if (!quiet) state.list = 'busy'
    listQuery.mark()
    poll.mark()
    askedAt = now()
    await hub.refresh()
    if (state.page === 'list') fails = hub.st.err ? fails + 1 : 0
    if (hub.st.err) {
      if (!quiet) state.list = 'unreadable'
      return
    }
    listRooms()
    state.list = 'ready'
  }
  function listRooms() {
    state.rooms = roomItems(hub.st.rooms)
    state.left = leftRows(leftRaw).filter(x => !state.rooms.some(a => a.id === x.id))
  }
  const listQuery = createPacedQuery({ run: () => (state.page === 'list' ? loadRooms({ quiet: state.list === 'ready' }) : undefined), shownMs: Infinity, now })
  let polling = null
  let fails = 0
  const poll = createPacedQuery({ run: () => (['room', 'waiting', 'list'].includes(state.page) ? refreshShown() : undefined), shown: () => screen.visible(), shownMs: () => soonerAfterFails(fails, LIFF_ROOM_POLL_MS), hiddenMs: Infinity, now })
  const refreshList = async () => { if (state.page === 'list' && state.list !== 'busy') await loadRooms({ quiet: true }) }
  function refreshShown() {
    running ??= (state.page === 'room' ? refreshRoom() : state.page === 'waiting' ? reopen() : refreshList()).finally(() => {
      running = null
      askAgain()
    })
    return running
  }
  async function askNow(sameMs = 0) {
    if (!screen.visible()) {
      missed = true
      return
    }
    const ago = now() - askedAt
    if (!missed && ago >= 0 && ago < sameMs) return
    missed = false
    if (running || loading) {
      again = true
      return
    }
    poll.mark()
    await refreshShown()
  }
  const ring = async payload => { if (!LIFF_QUIET_BELLS.includes(payload?.kind)) await askNow() }
  const catchUp = { wake: () => askNow(LIFF_WAKE_SAME_MS), joined: () => askNow(LIFF_JOIN_SAME_MS) }
  async function refreshRoom() {
    if (state.page !== 'room') return
    const id = state.room
    askedAt = now()
    await hub.refresh()
    if (state.page !== 'room' || state.room !== id) return
    if (hub.st.err) {
      settle(id, ROOM_LOAD_FAIL_TEXT)
      return
    }
    if (!hub.raw(id)) {
      gone()
      return
    }
    await hub.read(id, { force: id in readErr })
    if (state.page === 'room' && state.room === id) settle(id, readErr[id] ?? hub.st.readErr[id])
  }
  let failSeq = 0
  function settle(id, err, more = 1) {
    fails = err ? Math.max(1, fails + more) : 0
    const has = (hub.st.logs[id] ?? []).length > 0
    if (err && !has) {
      state.chat = 'unreadable'
      state.chatText = err
    } else state.chat = 'ready'
    if (err && has) {
      if (state.bar?.lost !== err && (!state.bar || state.bar.lost)) {
        failSeq += 1
        state.bar = { phase: 'failed', text: err, seq: failSeq, lost: err }
      }
    } else if (state.bar?.lost) state.bar = null
  }
  async function readRoom(id) {
    state.chat = (hub.st.logs[id] ?? []).length ? 'ready' : 'busy'
    const done = await hub.read(id, { force: true })
    if (state.page !== 'room' || state.room !== id) return
    const err = readErr[id] ?? hub.st.readErr[id]
    if (done || err || !hub.raw(id) || hub.st.logs[id]?.length) settle(id, err)
  }
  async function enterRoom(id) {
    state.room = id
    state.bar = null
    state.page = 'room'
    await readRoom(id)
    recallCards(hub.st, id)
    startPoll()
  }
  function startPoll() {
    poll.mark()
    if (polling === null) polling = every(() => void poll.tick(), LIFF_ROOM_TICK_MS)
  }
  const retryRoom = () => (state.page === 'waiting' ? openWaited(waited) : readRoom(state.room))
  hub.whenReadAgain(id => { if (state.page === 'room' && state.room === id) settle(id, readErr[id], 0) })
  const failBar = (id, text) => {
    failSeq += 1
    if (state.page !== 'room' || state.room !== id) return
    state.bar = { phase: 'failed', text, seq: failSeq }
  }
  const unsent = createUnsent({
    post: createPostText({ hub, getCore: () => null }),
    changed: () => { state.unsentAt += 1; keep?.save(unsent.saved()) },
    now,
  })
  let restored = !keep
  function restoreUnsent() {
    if (restored) return
    restored = true
    unsent.restore(keep.load().unsent)
  }
  async function send(text, opts) {
    const id = state.room
    state.bar = null
    const r = await unsent.send(roomChatId(id), text, opts)
    if (!r.ok) failBar(id, r.why)
    return r.ok
  }
  const actUnsent = (n, key) => {
    state.bar = null
    return unsent.act(roomChatId(state.room), n, key)
  }
  const attachTo = createSendAttachTo({ hub, getCore: () => null, afterRoomPost: () => {} })
  async function attach(item, caption, done, owner = roomChatId(state.room)) {
    const id = roomIdOf(owner)
    if (state.room === id) state.bar = null
    const r = await attachTo(roomChatId(id), item, caption, done)
    if (r?.ok === false) {
      hub.noteFail(id, 'send_failed', r.line)
      failBar(id, messageText('send_failed', { text: r.line }))
    }
    return r?.ok !== false
  }
  const cardSubmit = (reqId, submit) => hub.cardSubmit(state.room, reqId, submit === true)
  const cardSkip = reqId => hub.skipCard(state.room, reqId)
  function roomView() {
    const id = state.room
    const row = hub.rowOf(id)
    if (state.page !== 'room' || !row) return null
    const cards = roomCardRows(hub.st.myCards[id], hub.raw(id)?.members)
    const friend = roomPseudoFriend(row)
    return { friend: cards ? { ...friend, mentionable: withCardNotes(friend.mentionable, cards) } : friend, chat: state.chat, note: state.chatText, log: state.unsentAt ? [...hub.view(id), ...unsent.rows(roomChatId(id), hub.view(id))] : hub.view(id), card: hub.cardViewOf(id), bar: state.bar, cards, meAv: autoAvatarDataUrl(speakerAvatarSeed(hub.identityOf(id).key)) }
  }
  let joinedRoom = ''
  let waited = ''
  const unread = id => {
    waited = id
    state.page = 'waiting'
    state.text = id === joinedRoom ? LIFF_JOINED_FAIL : t('chat.room_waiting')
    fails = 1
    startPoll()
  }
  const settleRoom = id => (state.rooms.some(r => r.id === id) ? enterRoom(id) : gone())
  async function reopen() {
    const mine = opening
    await loadRooms({ quiet: true })
    if (stuck || mine !== opening || state.page !== 'waiting') return
    if (hub.st.err) fails += 1
    else await settleRoom(waited)
  }
  const openWaited = id => {
    state.page = 'loading'
    return go({ kind: 'room', id }, { replace: true })
  }
  const openJoined = id => {
    joinedRoom = id
    return openWaited(id)
  }
  const toList = () => (back ? back() : go({ kind: 'list' }, { replace: true }))
  const flow = createGroupFlow({
    api,
    copy: async () => {},
    openRoom: id => void openJoined(id),
    refreshRooms: async () => { if (state.page === 'list') await loadRooms() },
    getFriends: () => [],
    getRoom: () => null,
    logOf: () => [],
    reactive,
  })
  async function openConsent(route) {
    if (stuck) return state.page
    const mine = ++opening
    needConsent = true
    if (!login || !['invite', 'list', 'room'].includes(route?.kind)) {
      gone()
      return state.page
    }
    const c = state.consent
    c.route = route
    c.agree = false
    c.busy = false
    c.lead = ''
    if (route.kind === 'invite') {
      state.page = 'loading'
      const p = await login.invitePreview(route.id)
      if (stuck || mine !== opening) return state.page
      if (!p.ok || !p.valid) {
        gone(p.reason)
        return state.page
      }
      state.consent.lead = consentLead(p)
    }
    state.page = 'consent'
    return state.page
  }
  async function signup() {
    const c = state.consent
    if (state.page !== 'consent' || !c.agree || c.busy) return state.page
    c.busy = true
    let out
    try { out = await login.signup() } catch (e) {
      log('[ASN]', `LINE 入口建立帳號失敗：${String(e?.message ?? e)}`)
      out = { ok: false, reason: 'unusable' }
    } finally { c.busy = false }
    if (!out?.ok) {
      if (out?.reason !== 'redirecting') unusable(out?.reason)
      return state.page
    }
    needConsent = false
    if (c.route?.kind !== 'invite') return open(c.route)
    const mine = ++opening
    state.page = 'loading'
    await flow.openJoin(c.route.id)
    if (mine !== opening || state.page !== 'loading') return state.page
    state.page = 'invite'
    if (flow.state.code) await flow.acceptInvite()
    return state.page
  }
  const open = route => whole(() => openRoute(route))
  async function openRoute(route) {
    if (stuck) return state.page
    if (route?.kind !== 'invite') flow.close()
    if (needConsent) return openConsent(route)
    restoreUnsent()
    const mine = ++opening
    if (route?.kind === 'invite') {
      state.page = 'loading'
      await flow.openJoin(route.id)
      if (mine === opening && state.page === 'loading') state.page = 'invite'
      return state.page
    }
    if (route?.kind === 'room') {
      await loadRooms()
      if (stuck || mine !== opening) return state.page
      if (state.list !== 'ready') unread(route.id)
      else await settleRoom(route.id)
      return state.page
    }
    if (route?.kind === 'list') {
      state.page = 'list'
      fails = 0
      startPoll()
      await loadRooms()
      return state.page
    }
    gone(undefined, false)
    return state.page
  }
  function go(route, { replace = false } = {}) {
    nav(liffPath(route), { replace })
    return open(route)
  }
  const join = () => (flow.state.code ? flow.acceptInvite() : undefined)
  return { state, flow, hub, open, openConsent, signup, go, join, loadRooms, unusable, showUnusable, poll, listQuery, ring, catchUp, send, actUnsent, attach, cardSubmit, cardSkip, roomView, retryRoom, toList, restart, needLogin: () => login?.stopped?.() === true, loginAgain: () => login.again(), photoApi }
}

export const LiffApp = {
  name: 'LiffApp',
  components: { AsnButton, AsnNote, AsnRosterRow, AsnStatus, AsnToggle, AsnRoomCards, InvitePreview },
  props: { app: { type: Object, required: true }, layer: { type: Object, default: null } },
  setup(props) {
    const s = props.app.state
    const j = props.app.flow.state
    const c = s.consent
    const room = globalThis.Vue.computed(() => props.app.roomView())
    const listEl = globalThis.Vue.ref(null)
    const listShown = () => s.page === 'list' && s.list === 'ready'
    let listTop = 0
    globalThis.Vue.watch(listShown, on => { if (!on) listTop = listEl.value?.scrollTop ?? 0 })
    globalThis.Vue.watch(listShown, on => { if (on && listEl.value) listEl.value.scrollTop = listTop }, { flush: 'post' })
    const warnOf = draft => cardWarn(draft, room.value?.cards)
    const loadOlder = (id, opts) => {
      if (opts?.trim) return Promise.resolve({ more: true, added: 0 })
      return Number.isInteger(opts?.toSeq) ? props.app.hub.loadBack(s.room, opts.toSeq) : props.app.hub.loadOlder(s.room)
    }
    const pane = globalThis.Vue.ref(null)
    const onViewer = open => (open ? props.layer?.open(() => pane.value?.closeViewer()) : props.layer?.closed())
    const menuHold = close => {
      props.layer?.open(close)
      return () => props.layer?.closed()
    }
    return { t, s, j, c, room, warnOf, listEl, loadOlder, pane, onViewer, menuHold, LIFF_TITLE, LIFF_LIST_EMPTY, LIFF_LIST_FAIL, LIFF_LEFT_TAG, LIFF_PANE_PROPS, LIFF_CONSENT_TEXT, PRIVACY_NOTE, PRIVACY_POLICY_URL }
  },
  template: `<main class="liff" :class="'liff-' + s.page">
  <div class="liff-g" v-if="s.page === 'unusable'"><asn-status :kind="s.retry ? 'unreadable' : 'empty'" :text="s.text" :retry="s.retry" @retry="app.restart()"></asn-status></div>
  <div class="liff-g" v-else-if="s.page === 'loading'"><asn-status kind="busy"></asn-status></div>
  <template v-else-if="s.page === 'waiting'">
    <div class="liff-g"><asn-status kind="unreadable" :text="s.text" retry @retry="app.retryRoom()"></asn-status></div>
    <footer class="liff-foot"><asn-button @click="app.toList()">{{ t('chat.back_to_rooms') }}</asn-button></footer>
  </template>
  <template v-else-if="s.page === 'consent'">
    <header class="liff-bar"><h1 class="liff-title">{{ c.lead ? LIFF_TITLE.invite : LIFF_TITLE.signup }}</h1></header>
    <section class="liff-body">
      <p class="gs-lead">{{ c.lead || LIFF_CONSENT_TEXT.lead }}</p>
      <asn-note v-if="c.lead">{{ PRIVACY_NOTE }}</asn-note>
      <asn-toggle v-model="c.agree" :label="LIFF_CONSENT_TEXT.agree" :disabled="c.busy"></asn-toggle>
      <a class="liff-link" :href="PRIVACY_POLICY_URL">{{ LIFF_CONSENT_TEXT.policy }}</a>
    </section>
    <footer class="liff-foot">
      <asn-button level="primary" :disabled="!c.agree || c.busy" @click="app.signup()">{{ c.busy ? LIFF_CONSENT_TEXT.creating : c.lead ? LIFF_CONSENT_TEXT.join : LIFF_CONSENT_TEXT.create }}</asn-button>
    </footer>
  </template>
  <template v-else-if="s.page === 'invite'">
    <header class="liff-bar"><h1 class="liff-title">{{ LIFF_TITLE.invite }}</h1></header>
    <section class="liff-body">
      <invite-preview v-if="j.join" :join="j.join"></invite-preview>
      <asn-status v-if="j.error" kind="fail" :text="j.error"></asn-status>
    </section>
    <footer class="liff-foot">
      <asn-button level="primary" v-if="j.join" :disabled="j.busy" @click="app.join()">{{ j.busy ? '加入中…' : '加入群組' }}</asn-button>
      <asn-button level="primary" v-else :disabled="j.busy" @click="app.flow.lookup()">重試</asn-button>
    </footer>
  </template>
  <template v-else-if="s.page === 'list'">
    <header class="liff-bar"><h1 class="liff-title">{{ LIFF_TITLE.list }}</h1></header>
    <section class="liff-body liff-list" ref="listEl">
      <asn-status v-if="s.list === 'busy'" kind="busy"></asn-status>
      <div class="liff-g" v-else-if="s.list === 'unreadable'"><asn-status kind="unreadable" :text="LIFF_LIST_FAIL" retry @retry="app.loadRooms()"></asn-status></div>
      <div class="liff-g" v-else-if="!s.rooms.length && !s.left.length"><asn-status :text="LIFF_LIST_EMPTY"></asn-status></div>
      <template v-else>
        <asn-roster-row v-for="r in s.rooms" :key="r.id" kind="room" :name="r.name" :count="r.count" :psm="r.last" :unread="r.unread" @open="app.go({ kind: 'room', id: r.id })"></asn-roster-row>
        <asn-roster-row v-for="r in s.left" :key="'left-' + r.id" kind="room" :name="r.name" class="liff-left" :note="LIFF_LEFT_TAG" @open="app.go({ kind: 'room', id: r.id })"></asn-roster-row>
      </template>
    </section>
  </template>
  <template v-else-if="s.page === 'room' && room">
    <header class="liff-bar"><h1 class="liff-title">{{ room.friend.nick }}</h1></header>
    <section class="liff-body" v-if="room.chat === 'busy'"><asn-status kind="busy"></asn-status></section>
    <div class="liff-g" v-else-if="room.chat === 'unreadable'"><asn-status kind="unreadable" :text="room.note" retry @retry="app.retryRoom()"></asn-status></div>
    <div class="chat-stack m-chat is-room liff-chat" v-else>
      <chat-pane :friend="room.friend" :log="room.log" v-bind="LIFF_PANE_PROPS" :me-av="room.meAv" :photo-api="app.photoApi" :load-older="loadOlder" :room-card="room.card" room-card-layout="stack" dialog-layout="stack" :op-note="room.bar" ref="pane" :menu-hold="menuHold" @viewer="onViewer" @send="(text, opts) => app.send(text, opts)" @unsent="(n, key) => app.actUnsent(n, key)" @attach="(p, cap, done, owner) => app.attach(p, cap, done, owner)" @group-card-submit="(rid, ok) => app.cardSubmit(rid, ok)" @group-card-skip="rid => app.cardSkip(rid)"><template #compose-top="top"><asn-room-cards v-if="room.cards" :rows="room.cards" :warn="warnOf(top.draft)"></asn-room-cards></template></chat-pane>
    </div>
  </template>
  <footer class="liff-foot" v-if="s.page === 'unusable' && s.leave"><asn-button @click="app.toList()">{{ t('chat.back_to_rooms') }}</asn-button></footer>
  <footer class="liff-foot" v-if="s.page === 'unusable' && app.needLogin()"><asn-button level="primary" @click="app.loginAgain()">重新登入</asn-button></footer>
</main>`,
}
