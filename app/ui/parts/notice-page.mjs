import { NOTICE_CATS, NOTICE_CAT_ALL, NOTICE_CAT_LABEL, NOTICE_LABEL, isNoticeFriend, noticeFriend } from '../lib/notice/notice.mjs'
import { createFirstSeen, filterNoticeFeed, noticeFeed } from '../lib/notice/notice-feed.mjs'
import { contextMessages } from '../lib/notice/notice-context.mjs'
import { AsnNoticeFeedList, AsnNoticeHidden } from './notice-feed-list.mjs'
import { claudeLoginLostEither, claudeQuotaOutFromRoster } from '../lib/account/account-roster.mjs'
import { chatStateIn } from '../lib/notice/ask-box.mjs'
import { newDevicePendingOf } from '../lib/device/device-replace.mjs'
import { narrowChatPaneProps } from '../lib/roster/narrow-chat-view.mjs'
import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnPhoneHead } from './phone-frame.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { t } from '../lib/i18n/t.mjs'

export const AsnNoticePage = {
  name: 'AsnNoticePage',
  components: { AsnButton, AsnStatus, AsnNoticeFeedList, AsnNoticeHidden, AsnPhoneHead, LineIcon },
  props: {
    unreadCount: { type: Number, default: 0 },
    filter: { type: Object, default: () => globalThis.Vue.reactive({ cat: NOTICE_CAT_ALL }) },
    hidden: { type: Number, default: 0 },
    rows: { type: Array, default: () => [] },
    confirm: { type: Object, default: null },
    chat: { type: Object, default: null },
    me: { type: Object, default: null },
    log: { type: Array, default: () => [] },
    friendAv: { type: String, default: '' },
    meAv: { type: String, default: '' },
    pane: { type: Object, default: () => ({}) },
    photoApi: { type: Object, default: null },
    hintNames: { type: Array, default: () => [] },
    loadOlder: { type: Function, default: null },
  },
  emits: ['action', 'dismiss', 'yes', 'no', 'go', 'markAll', 'avatar'],
  setup(props) {
    const { computed, ref } = globalThis.Vue
    const cat = computed({ get: () => props.filter.cat, set: v => { props.filter.cat = v } })
    const catsOpen = ref(false)
    const filterLabel = computed(() => (cat.value === NOTICE_CAT_ALL ? t('notice.filter') : t('notice.filter_on', { name: NOTICE_CAT_LABEL[cat.value] })))
    const shownLog = computed(() => filterNoticeFeed(props.log, cat.value))
    const shownRows = computed(() => (cat.value === NOTICE_CAT_ALL ? props.rows : []))
    return { cat, catsOpen, filterLabel, shownLog, shownRows, NOTICE_CATS, NOTICE_CAT_ALL, NOTICE_LABEL }
  },
  template: `<asn-phone-head :avatar="meAv" :avatar-class="me ? 'st-' + me.status : ''" :title="NOTICE_LABEL" @avatar="$emit('avatar')"><template #right><button class="m-icon-btn m-notice-filter" type="button" :class="{ on: cat !== NOTICE_CAT_ALL }" :aria-label="filterLabel" :title="filterLabel" :aria-expanded="catsOpen" @click="catsOpen = !catsOpen"><line-icon class="m-ic" name="filter" :size="24"></line-icon></button></template></asn-phone-head>
  <asn-notice-feed-list v-if="catsOpen" v-model:cat="cat" head-only :cats="NOTICE_CATS" :unread-count="unreadCount" @mark-all="$emit('markAll')"></asn-notice-feed-list>
  <asn-notice-hidden :count="hidden" @show="cat = NOTICE_CAT_ALL"></asn-notice-hidden>
  <chat-pane v-if="chat && (cat === NOTICE_CAT_ALL || shownLog.length)" :friend="chat" :me="me" :log="shownLog" :friend-av="friendAv" :me-av="meAv" v-bind="pane" :photo-api="photoApi" :hint-names="hintNames" :load-older="loadOlder">
    <template #local-item="{ m }"><asn-notice-list :rows="[m.row]" :confirm="confirm" @action="(r, id) => $emit('action', r, id)" @dismiss="r => $emit('dismiss', r)" @yes="r => $emit('yes', r)" @no="r => $emit('no', r)"></asn-notice-list></template>
    <template #msg-extra="{ m }"><div class="m-notice-go" v-if="m.go"><asn-button @click="$emit('go', m.go)">{{ m.go.label }}</asn-button></div></template>
  </chat-pane>
  <div class="m-scroll" v-else-if="chat || (cat !== NOTICE_CAT_ALL && !shownRows.length)"><asn-status kind="empty" text="這一類目前沒有通知。"></asn-status></div>
  <asn-notice-list v-else-if="shownRows.length" :rows="shownRows" :confirm="confirm" @action="(r, id) => $emit('action', r, id)" @dismiss="r => $emit('dismiss', r)" @yes="r => $emit('yes', r)" @no="r => $emit('no', r)"></asn-notice-list>
  <div class="m-scroll" v-else><div class="empty-list">還沒有通知。</div></div>`,
}

export function useNarrowNotice({ paneOnly, tab, fourthViewing, friends, log, locals = null, context = null, devices, roster, unread, markAllRead, refreshRoster, caps, filter = null, screen = null, replaceState = null, refreshReplace = null }) {
  if (typeof caps?.touchKeyboard !== 'boolean') throw new Error('useNarrowNotice 需要 caps.touchKeyboard（能力表沒傳到，通知頁對話的 Enter 行為不能用猜的）')
  const { computed, watch } = globalThis.Vue
  const shown = computed(() => paneOnly.value === 'list' && !fourthViewing.value && tab.value === 'notice')
  const chat = computed(() => friends.value.find(isNoticeFriend) ?? (contextMessages(context?.value ?? []).length ? noticeFriend() : null))
  const firstSeen = createFirstSeen()
  const feed = computed(() => noticeFeed(log.value, {
    locals: locals?.value ?? [], firstSeen, now: Date.now(),
    context: context?.value ?? [],
    goOpts: {
      loginLost: node => claudeLoginLostEither(devices.value, roster.value, node),
      quotaOut: (node, since) => claudeQuotaOutFromRoster(roster.value, node, { since }),
      chatState: chatStateIn(friends.value),
      newDevicePending: (node, since) => newDevicePendingOf(devices.value, replaceState, node, since),
    },
  }))
  const read = () => { if (shown.value && unread.value) markAllRead() }
  watch(shown, v => { if (!v) return; void refreshRoster(); void refreshReplace?.(); read() }, { immediate: true })
  watch(unread, () => { if (document.hasFocus()) read() })
  watch(() => filter?.cat, read)
  window.addEventListener('focus', read)
  return { chat, log: feed, pane: Object.freeze({ ...narrowChatPaneProps({ touchKeyboard: caps.touchKeyboard }), active: false, screen }) }
}
