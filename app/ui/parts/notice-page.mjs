import { isNoticeFriend } from '../lib/notice/notice.mjs'
import { createFirstSeen, noticeFeed } from '../lib/notice/notice-feed.mjs'
import { claudeLoginLostEither, claudeQuotaOutFromRoster } from '../lib/account/account-roster.mjs'
import { chatStateIn } from '../lib/notice/ask-box.mjs'
import { newDevicePendingOf } from '../lib/device/device-replace.mjs'
import { narrowChatPaneProps } from '../lib/roster/narrow-chat-view.mjs'
import { AsnButton } from '../lib/core/ui-kit.mjs'

export const AsnNoticePage = {
  name: 'AsnNoticePage',
  components: { AsnButton },
  props: {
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
  emits: ['action', 'dismiss', 'yes', 'no', 'go'],
  template: `<header class="m-head m-chathead">
    <div class="m-head-tx"><div class="m-title">通知</div></div>
  </header>
  <chat-pane v-if="chat" :friend="chat" :me="me" :log="log" :friend-av="friendAv" :me-av="meAv" v-bind="pane" :photo-api="photoApi" :hint-names="hintNames" :load-older="loadOlder">
    <template #local-item="{ m }"><asn-notice-list :rows="[m.row]" :confirm="confirm" @action="(r, id) => $emit('action', r, id)" @dismiss="r => $emit('dismiss', r)" @yes="r => $emit('yes', r)" @no="r => $emit('no', r)"></asn-notice-list></template>
    <template #msg-extra="{ m }"><div class="m-notice-go" v-if="m.go"><asn-button @click="$emit('go', m.go)">{{ m.go.label }}</asn-button></div></template>
  </chat-pane>
  <asn-notice-list v-else-if="rows.length" :rows="rows" :confirm="confirm" @action="(r, id) => $emit('action', r, id)" @dismiss="r => $emit('dismiss', r)" @yes="r => $emit('yes', r)" @no="r => $emit('no', r)"></asn-notice-list>
  <div class="m-scroll" v-else><div class="empty-list">還沒有通知。</div></div>`,
}

export function useNarrowNotice({ paneOnly, tab, fourthViewing, friends, log, locals = null, devices, roster, unread, markAllRead, refreshRoster, isPhone = false, screen = null, replaceState = null, refreshReplace = null }) {
  const { computed, watch } = globalThis.Vue
  const shown = computed(() => paneOnly.value === 'list' && !fourthViewing.value && tab.value === 'notice')
  const chat = computed(() => friends.value.find(isNoticeFriend) ?? null)
  const firstSeen = createFirstSeen()
  const feed = computed(() => noticeFeed(log.value, {
    locals: locals?.value ?? [], firstSeen, now: Date.now(),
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
  window.addEventListener('focus', read)
  return { chat, log: feed, pane: Object.freeze({ ...narrowChatPaneProps({ isPhone }), active: false, screen }) }
}
