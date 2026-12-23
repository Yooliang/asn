import { createGroupApi, groupErrorText } from '../rooms/groups.mjs'
import { createGroupFlow } from '../rooms/group-flow.mjs'
import { InvitePreview } from '../rooms/invite-preview.mjs'
import { roomItems } from '../mobile/mobile-rooms.mjs'
import { AsnButton, AsnStatus } from '../core/ui-kit.mjs'
import { AsnRosterRow } from '../../parts/roster-row.mjs'
import { LIFF_TEXT } from './liff-login.mjs'
import { LIFF_UNUSABLE_CODE } from './liff-host.mjs'
import { liffPath } from './liff-route.mjs'

export const LIFF_TITLE = Object.freeze({ invite: '加入群組', list: '協作群組' })
export const LIFF_LIST_EMPTY = '還沒有加入任何協作群組'
export const LIFF_LIST_FAIL = '讀不到協作群組'
export const LIFF_LEFT_TAG = '已移出'
export const LIFF_DEAD_INVITE = Object.freeze(['invalid_invite', 'invite_used', 'invite_expired', 'invite_revoked', 'not_found'])

export const leftRows = list => (Array.isArray(list) ? list : []).filter(r => typeof r?.id === 'string' && r.id).map(r => ({ id: r.id, name: String(r.name || '未命名的群組') }))

const DEAD_TEXT = new Set(LIFF_DEAD_INVITE.map(code => groupErrorText(code)))
export const deadInvite = e => e != null && DEAD_TEXT.has(groupErrorText(e))

export function createLiffApp({ hostCall, nav, reactive = x => x, log = console.warn }) {
  const state = reactive({ page: 'loading', text: '', rooms: [], left: [], list: 'busy' })
  let previewErr = null
  const call = async (cmd, args) => {
    try { return await hostCall(cmd, args) } catch (e) {
      if (e?.code === LIFF_UNUSABLE_CODE) unusable(e.reason)
      throw e
    }
  }
  const base = createGroupApi(call)
  const api = {
    ...base,
    invitePreview: async code => {
      previewErr = null
      try { return await base.invitePreview(code) } catch (e) { previewErr = e; throw e }
    },
  }
  const showUnusable = text => {
    state.page = 'unusable'
    state.text = text || LIFF_TEXT.unusable
  }
  const unusable = reason => showUnusable(LIFF_TEXT[reason])
  async function loadRooms() {
    state.list = 'busy'
    try {
      const r = await call('relay_rooms')
      state.rooms = roomItems(r?.rooms)
      state.left = leftRows(r?.left_rooms).filter(x => !state.rooms.some(a => a.id === x.id))
      state.list = 'ready'
    } catch (e) {
      log('[ASN]', `LINE 入口讀不到群組清單：${String(e?.message ?? e)}`)
      state.list = 'unreadable'
    }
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
      if (state.page !== 'loading') return state.page
      if (flow.state.error && deadInvite(previewErr)) unusable()
      else state.page = 'invite'
      return state.page
    }
    if (route?.kind === 'list' || route?.kind === 'room') {
      state.page = 'list'
      await loadRooms()
      if (route.kind === 'room' && state.list === 'ready' && !state.rooms.some(r => r.id === route.id)) unusable()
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
  return { state, flow, open, go, join, loadRooms, unusable, showUnusable }
}

export const LiffApp = {
  name: 'LiffApp',
  components: { AsnButton, AsnRosterRow, AsnStatus, InvitePreview },
  props: { app: { type: Object, required: true } },
  setup(props) {
    const s = props.app.state
    const j = props.app.flow.state
    return { s, j, LIFF_TITLE, LIFF_LIST_EMPTY, LIFF_LIST_FAIL, LIFF_LEFT_TAG }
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
</main>`,
}
