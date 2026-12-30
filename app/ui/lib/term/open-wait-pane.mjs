import { OPEN_WAIT_POLL_MS, REMOTE_AVAIL_RETRY_MS, isRemotePending, openWaitQuery, openWaitView, probeOpenWait, remotePendingView } from '../launch/open-wait.mjs'
import { RemoteView, askRemoteWhy, useScreenGrant } from './term-remote.mjs'
import { INPUT_LABEL, INPUT_TEXT, INPUT_TIP, RemoteInput } from './term-remote-input.mjs'
import { plain } from '../chat/text.mjs'
import { TermView } from './term-view.mjs'
import { AsnButton, AsnNote } from '../core/ui-kit.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export const RemoteOpen = {
  name: 'RemoteOpen',
  components: { RemoteView, RemoteInput },
  props: { friend: Object, remoteViewApi: Object, remoteInputApi: Object, eventHub: Object, active: { type: Boolean, default: true }, typing: { type: Boolean, default: false }, typeOk: { type: Boolean, default: false } },
  emits: ['back', 'type', 'screen', 'refused'],
  setup(props, { emit }) {
    const { ref, nextTick } = Vue
    const rin = ref(null)
    const press = k => {
      if (!k?.seq || !props.typeOk) return
      if (!props.typing) emit('type')
      nextTick(() => rin.value?.sendKey?.(k.seq))
    }
    useScreenGrant({ api: () => props.remoteViewApi, shown: Vue.ref(true), friendId: () => props.friend?.id })
    return { machine: Vue.computed(() => props.friend?.device || props.friend?.machine || ''), rin, press }
  },
  template: `
<remote-input v-if="typing" ref="rin" :key="'in:' + friend.id" :api="remoteInputApi" :event-hub="eventHub" :node="friend.node" :name="friend.agent" :machine="machine" :active="active" @back="$emit('back')" @screen="$emit('screen', $event)" @refused="$emit('refused', $event)"></remote-input>
<remote-view v-else :key="friend.id" :api="remoteViewApi" :event-hub="eventHub" :node="friend.node" :name="friend.agent" :machine="machine" :active="active" @screen="$emit('screen', $event)"></remote-view>
<slot name="keys" :press="press" :usable="typeOk"></slot>`,
}

export const OpenWaitPane = {
  name: 'OpenWaitPane',
  components: { TermView, RemoteOpen, AsnNote, AsnButton },
  props: { friend: Object, friends: { type: Array, default: () => [] }, selfNode: String, api: Object, remoteViewApi: Object, remoteInputApi: Object, eventHub: Object, active: { type: Boolean, default: true }, endOnLeave: { type: Boolean, default: false } },
  emits: ['term', 'screen'],
  setup(props, { emit }) {
    const { ref, computed, watch, onMounted, onBeforeUnmount } = Vue
    const state = ref(null), tick = ref(Date.now()), on = ref(false), typing = ref(false), avail = ref(null), cannot = ref(''), blocked = ref('')
    const remote = computed(() => isRemotePending(props.friend, props.selfNode))
    const query = () => (props.api?.pane ? openWaitQuery(props.friend, props.selfNode) : null)
    const view = computed(() => (remote.value
      ? remotePendingView(props.friend, { hasView: Boolean(props.remoteViewApi), hasInput: Boolean(props.remoteInputApi), avail: avail.value, cannot: cannot.value, refused: blocked.value !== '' })
      : openWaitView(props.friend, state.value, { friends: props.friends, now: tick.value })))
    const open = computed(() => on.value && Boolean(view.value.button) && !view.value.buttonOff)
    const typingShown = computed(() => remote.value && open.value && typing.value && view.value.typeButton && !typeLocked.value)
    const typeLocked = computed(() => view.value.typeOff === true || blocked.value !== '')
    const onRefused = reason => { typing.value = false; blocked.value = INPUT_TEXT.refused(reason) }
    watch(open, v => { emit('term', v); if (!v) { typing.value = false; blocked.value = '' } })
    let askedAt = 0
    async function probeRemote() {
      if (!remote.value || !props.remoteViewApi || avail.value === true || !props.active) return
      if (sinceMs(askedAt, Date.now()) < REMOTE_AVAIL_RETRY_MS) return
      askedAt = Date.now()
      const id = props.friend.id
      const r = await askRemoteWhy(props.remoteViewApi, props.friend.node)
      if (props.friend?.id !== id) return
      avail.value = r.avail
      cannot.value = r.why
    }
    let busy = false, timer = 0
    async function probe() {
      if (!props.active) return
      tick.value = Date.now()
      void probeRemote()
      const q = query()
      if (!q || busy) return
      busy = true
      const id = props.friend.id
      const next = await probeOpenWait(props.api, q, state.value, { after: props.friend.launchSince })
      busy = false
      if (props.friend?.id === id) state.value = next
    }
    onMounted(() => { void probe(); timer = setInterval(() => void probe(), OPEN_WAIT_POLL_MS) })
    onBeforeUnmount(() => clearInterval(timer))
    watch(() => props.active, v => { if (v) void probe(); else if (props.endOnLeave) on.value = false })
    watch(() => props.friend?.id, () => { state.value = null; on.value = false; typing.value = false; blocked.value = ''; avail.value = null; cannot.value = ''; askedAt = 0; void probe() })
    return { state, view, on, open, typing, typingShown, typeLocked, blocked, onRefused, remote, plain, INPUT_LABEL, INPUT_TIP }
  },
  template: `
<div v-if="view.show" class="pane term-pane open-wait" :class="{ 'term-pane-live': open }" :style="friend.pending || open ? null : { flex: 'none', height: 'auto' }">
  <div class="tp-head"><span v-if="friend.pending"><b>{{ plain(friend.nick) }}</b> <span class="term-state" v-if="view.label">{{ view.label }}</span></span><asn-button v-if="view.button" style="margin-left: auto" :disabled="view.buttonOff === true" :aria-pressed="open" @click="on = !on">{{ view.button }}</asn-button><asn-button v-if="remote && open && view.typeButton" :disabled="typeLocked" :aria-pressed="typingShown" :title="INPUT_TIP" @click="typing = !typing">{{ INPUT_LABEL }}</asn-button></div>
  <asn-note v-if="view.note || blocked" style="padding: var(--sp-1) var(--sp-3)">{{ blocked ? [view.note, blocked].filter(Boolean).join('') : view.note }}</asn-note>
  <slot></slot>
  <div class="tp-body" v-if="open && remote"><remote-open :friend="friend" :remote-view-api="remoteViewApi" :remote-input-api="remoteInputApi" :event-hub="eventHub" :active="active" :typing="typingShown" :type-ok="!typeLocked" @refused="onRefused" @back="typing = false" @type="typing = true" @screen="$emit('screen', $event)"><template #keys="k"><slot name="keys" v-bind="k"></slot></template></remote-open></div>
  <div class="tp-body" v-else-if="open"><term-view :key="state.pane.id" :api="api" :event-hub="eventHub" :id="state.pane.id" :name="state.pane.name" :active="active"></term-view></div>
</div>`,
}
