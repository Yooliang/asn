import { createGroupApi, groupErrorText } from '../rooms/groups.mjs'
import { createGroupFlow } from '../rooms/group-flow.mjs'
import { InvitePreview } from '../rooms/invite-preview.mjs'
import { ROOM_POLL_MS, roomChatId, roomItems, roomPseudoFriend } from '../mobile/mobile-rooms.mjs'
import { createRoomHub } from '../rooms/room-hub.mjs'
import { createSendAttachTo } from '../photo/attach-send.mjs'
import { makePhotoApi } from '../core/tauri.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'
import { messageText } from '../notice/notify.mjs'
import { NARROW_CHAT_PANE_PROPS } from '../roster/narrow-chat-view.mjs'
import { AsnButton, AsnStatus } from '../core/ui-kit.mjs'
import { AsnRosterRow } from '../../parts/roster-row.mjs'
import { LIFF_TEXT } from './liff-login.mjs'
import { LIFF_UNUSABLE_CODE } from './liff-host.mjs'
import { liffPath } from './liff-route.mjs'

export const LIFF_TITLE = Object.freeze({ invite: '加入群組', list: '協作群組' })
export const LIFF_LIST_EMPTY = '還沒有加入任何協作群組'
export const LIFF_LIST_FAIL = '讀不到協作群組'
export const LIFF_LEFT_TAG = '已移出'
export const LIFF_ROOM_POLL_MS = ROOM_POLL_MS
export const LIFF_FAIL_KEEP = 20
export const LIFF_PANE_PROPS = Object.freeze({ ...NARROW_CHAT_PANE_PROPS, enterSends: false, active: false, usageBar: false })
export const LIFF_DEAD_INVITE = Object.freeze(['invalid_invite', 'invite_used', 'invite_expired', 'invite_revoked', 'not_found'])

export const leftRows = list => (Array.isArray(list) ? list : []).filter(r => typeof r?.id === 'string' && r.id).map(r => ({ id: r.id, name: String(r.name || '未命名的群組') }))

const DEAD_TEXT = new Set(LIFF_DEAD_INVITE.map(code => groupErrorText(code)))
export const deadInvite = e => e != null && DEAD_TEXT.has(groupErrorText(e))

const pageShown = () => globalThis.document?.visibilityState !== 'hidden'

export function createLiffApp({ hostCall, nav, reactive = x => x, log = console.warn, every = (fn, ms) => { const t = setInterval(fn, ms); t?.unref?.(); return t }, shown = pageShown, now = () => Date.now() }) {
  const state = reactive({ page: 'loading', text: '', rooms: [], left: [], list: 'busy', room: '', fails: {}, bar: null })
  const call = async (cmd, args) => {
    try { return await hostCall(cmd, args) } catch (e) {
      if (e?.code === LIFF_UNUSABLE_CODE) unusable(e.reason)
      throw e
    }
  }
  const base = createGroupApi(call)
  const inviteCall = fn => async code => {
    try { return await fn(code) } catch (e) {
      if (deadInvite(e)) unusable()
      throw e
    }
  }
  const api = { ...base, invitePreview: inviteCall(base.invitePreview), inviteAccept: inviteCall(base.inviteAccept) }
  const showUnusable = text => {
    state.page = 'unusable'
    state.text = text || LIFF_TEXT.unusable
  }
  const unusable = reason => showUnusable(LIFF_TEXT[reason])
  let leftRaw = []
  const hub = createRoomHub({
    invoke: call,
    groupApi: base,
    selfNode: '',
    windowName: '',
    photos: true,
    reactive,
    visible: id => state.page === 'room' && state.room === id && shown(),
    onRooms: r => { leftRaw = r?.left_rooms },
    onFail: e => log('[ASN]', `LINE 入口讀不到群組清單：${String(e?.message ?? e)}`),
  })
  async function loadRooms() {
    state.list = 'busy'
    await hub.refresh()
    if (hub.st.err) {
      state.list = 'unreadable'
      return
    }
    state.rooms = roomItems(hub.st.rooms)
    state.left = leftRows(leftRaw).filter(x => !state.rooms.some(a => a.id === x.id))
    state.list = 'ready'
  }
  let polling = null
  async function tick() {
    if (state.page !== 'room' || !shown()) return
    const id = state.room
    await hub.refresh()
    if (hub.st.err || state.page !== 'room' || state.room !== id) return
    if (!hub.raw(id)) {
      unusable()
      return
    }
    await hub.read(id)
  }
  async function enterRoom(id) {
    state.room = id
    state.bar = null
    state.page = 'room'
    await hub.read(id, { force: true })
    if (polling === null) polling = every(() => void tick(), LIFF_ROOM_POLL_MS)
  }
  let failSeq = 0
  const fail = (id, key, text) => {
    failSeq += 1
    state.fails[id] = [...(state.fails[id] ?? []), { key, text, t: now(), n: failSeq }].slice(-LIFF_FAIL_KEEP)
    state.bar = { phase: 'failed', text: messageText(key, { text }), seq: failSeq }
  }
  async function send(text, opts) {
    const id = state.room
    state.bar = null
    const ok = await hub.post(id, text, { replySeq: opts?.replySeq })
    if (!ok) fail(id, 'send_lost', hub.st.note)
    return ok
  }
  const attachTo = createSendAttachTo({ hub, getCore: () => null, afterRoomPost: () => {} })
  async function attach(item, caption, done) {
    const id = state.room
    state.bar = null
    const r = await attachTo(roomChatId(id), item, caption, done)
    if (r?.ok === false) fail(id, 'send_failed', r.error)
    return r?.ok !== false
  }
  const cardSubmit = (reqId, submit) => hub.cardSubmit(state.room, reqId, submit === true)
  const cardSkip = reqId => hub.skipCard(state.room, reqId)
  const photoApi = Object.freeze((({ fetch, save }) => ({ fetch, save }))(makePhotoApi(call)))
  function roomView() {
    const id = state.room
    const row = hub.rowOf(id)
    if (state.page !== 'room' || !row) return null
    const fails = (state.fails[id] ?? []).map(f => tableRecordRow(f.key, { text: f.text }, { t: f.t, id: `liff-fail-${f.n}` }))
    return { friend: roomPseudoFriend(row), log: [...hub.view(id), ...fails], card: hub.cardViewOf(id), bar: state.bar }
  }
  const flow = createGroupFlow({
    api,
    copy: async () => {},
    openRoom: id => void go({ kind: 'room', id }, { replace: true }),
    refreshRooms: async () => {},
    getFriends: () => [],
    getRoom: () => null,
    logOf: () => [],
    reactive,
  })
  async function open(route) {
    if (state.page === 'unusable') return state.page
    if (route?.kind === 'invite') {
      state.page = 'loading'
      await flow.openJoin(route.id)
      if (state.page === 'loading') state.page = 'invite'
      return state.page
    }
    if (route?.kind === 'room') {
      await loadRooms()
      if (state.page === 'unusable') return state.page
      if (state.list !== 'ready') state.page = 'list'
      else if (!state.rooms.some(r => r.id === route.id)) unusable()
      else await enterRoom(route.id)
      return state.page
    }
    if (route?.kind === 'list') {
      state.page = 'list'
      await loadRooms()
      return state.page
    }
    unusable()
    return state.page
  }
  function go(route, { replace = false } = {}) {
    nav(liffPath(route), { replace })
    return open(route)
  }
  const join = () => (flow.state.code ? flow.acceptInvite() : undefined)
  return { state, flow, hub, open, go, join, loadRooms, unusable, showUnusable, tick, send, attach, cardSubmit, cardSkip, roomView, photoApi }
}

export const LiffApp = {
  name: 'LiffApp',
  components: { AsnButton, AsnRosterRow, AsnStatus, InvitePreview },
  props: { app: { type: Object, required: true } },
  setup(props) {
    const s = props.app.state
    const j = props.app.flow.state
    const room = globalThis.Vue.computed(() => props.app.roomView())
    return { s, j, room, LIFF_TITLE, LIFF_LIST_EMPTY, LIFF_LIST_FAIL, LIFF_LEFT_TAG, LIFF_PANE_PROPS }
  },
  template: `<main class="liff" :class="'liff-' + s.page">
  <div class="liff-g" v-if="s.page === 'unusable'"><asn-status :text="s.text"></asn-status></div>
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
    <section class="liff-body liff-list">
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
    <div class="chat-stack m-chat is-room liff-chat">
      <chat-pane :friend="room.friend" :log="room.log" v-bind="LIFF_PANE_PROPS" :photo-api="app.photoApi" :room-card="room.card" room-card-layout="stack" :op-note="room.bar" @send="(text, opts) => app.send(text, opts)" @attach="(p, cap, done) => app.attach(p, cap, done)" @group-card-submit="(rid, ok) => app.cardSubmit(rid, ok)" @group-card-skip="rid => app.cardSkip(rid)"></chat-pane>
    </div>
  </template>
</main>`,
}
