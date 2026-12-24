import { PRIVACY_NOTE, createGroupApi, groupErrorText } from '../rooms/groups.mjs'
import { createGroupFlow } from '../rooms/group-flow.mjs'
import { InvitePreview } from '../rooms/invite-preview.mjs'
import { roomItems } from '../mobile/mobile-rooms.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../core/ui-kit.mjs'
import { AsnRosterRow } from '../../parts/roster-row.mjs'
import { AsnToggle } from '../../parts/setting-parts.mjs'
import { LIFF_TEXT } from './liff-login.mjs'
import { LIFF_UNUSABLE_CODE } from './liff-host.mjs'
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
export const LIFF_DEAD_INVITE = Object.freeze(['invalid_invite', 'invite_used', 'invite_expired', 'invite_revoked', 'not_found'])

const DEAD_TEXT = new Set(LIFF_DEAD_INVITE.map(code => groupErrorText(code)))
export const deadInvite = e => e != null && DEAD_TEXT.has(groupErrorText(e))

export function createLiffApp({ hostCall, nav, login = null, reactive = x => x, log = console.warn }) {
  const state = reactive({ page: 'loading', text: '', rooms: [], list: 'busy', consent: { route: null, agree: false, busy: false, lead: '' } })
  let needConsent = false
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
  async function loadRooms() {
    state.list = 'busy'
    try {
      const r = await call('relay_rooms')
      state.rooms = roomItems(r?.rooms)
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
  async function openConsent(route) {
    if (state.page === 'unusable') return state.page
    needConsent = true
    if (!login || !['invite', 'list', 'room'].includes(route?.kind)) {
      unusable()
      return state.page
    }
    Object.assign(state.consent, { route, agree: false, busy: false, lead: '' })
    if (route.kind === 'invite') {
      state.page = 'loading'
      const p = await login.invitePreview(route.id)
      if (state.page !== 'loading') return state.page
      if (!p.ok || !p.valid) {
        unusable(p.ok ? '' : p.reason)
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
    state.page = 'loading'
    await flow.openJoin(c.route.id)
    if (state.page !== 'loading') return state.page
    state.page = 'invite'
    if (flow.state.code) await flow.acceptInvite()
    return state.page
  }
  async function open(route) {
    if (state.page === 'unusable') return state.page
    if (needConsent) return openConsent(route)
    if (route?.kind === 'invite') {
      state.page = 'loading'
      await flow.openJoin(route.id)
      if (state.page === 'loading') state.page = 'invite'
      return state.page
    }
    if (route?.kind === 'list' || route?.kind === 'room') {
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
  return { state, flow, open, openConsent, signup, go, join, loadRooms, unusable, showUnusable }
}

export const LiffApp = {
  name: 'LiffApp',
  components: { AsnButton, AsnNote, AsnRosterRow, AsnStatus, AsnToggle, InvitePreview },
  props: { app: { type: Object, required: true } },
  setup(props) {
    const s = props.app.state
    const j = props.app.flow.state
    const c = s.consent
    return { s, j, c, LIFF_TITLE, LIFF_LIST_EMPTY, LIFF_LIST_FAIL, LIFF_CONSENT_TEXT, PRIVACY_NOTE, PRIVACY_POLICY_URL }
  },
  template: `<main class="liff" :class="'liff-' + s.page">
  <div class="liff-g" v-if="s.page === 'unusable'"><asn-status :text="s.text"></asn-status></div>
  <template v-else-if="s.page === 'consent'">
    <header class="liff-bar"><h1 class="liff-title">{{ c.lead ? LIFF_TITLE.invite : LIFF_TITLE.signup }}</h1></header>
    <section class="liff-body">
      <p class="gs-lead">{{ c.lead || LIFF_CONSENT_TEXT.lead }}</p>
      <asn-note v-if="c.lead">{{ PRIVACY_NOTE }}</asn-note>
      <asn-toggle v-model="c.agree" :label="LIFF_CONSENT_TEXT.agree" :disabled="c.busy"></asn-toggle>
      <a class="liff-link" :href="PRIVACY_POLICY_URL" target="_blank" rel="noopener">{{ LIFF_CONSENT_TEXT.policy }}</a>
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
    <section class="liff-body liff-list">
      <asn-status v-if="s.list === 'busy'" kind="busy"></asn-status>
      <div class="liff-g" v-else-if="s.list === 'unreadable'"><asn-status kind="unreadable" :text="LIFF_LIST_FAIL" retry @retry="app.loadRooms()"></asn-status></div>
      <div class="liff-g" v-else-if="!s.rooms.length"><asn-status :text="LIFF_LIST_EMPTY"></asn-status></div>
      <asn-roster-row v-else v-for="r in s.rooms" :key="r.id" kind="room" :name="r.name" :count="r.count" :psm="r.last" :unread="r.unread" @open="app.go({ kind: 'room', id: r.id })"></asn-roster-row>
    </section>
  </template>
</main>`,
}
