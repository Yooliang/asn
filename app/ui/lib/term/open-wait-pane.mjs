// 暫時列點進去的畫面、codex 僅顯示列上面那一段（#3113）：標題列右側「終端」、下面一行說明、按了在這裡看那個窗。
import { OPEN_WAIT_POLL_MS, openWaitQuery, openWaitView, probeOpenWait } from '../launch/open-wait.mjs'
import { plain } from '../chat/text.mjs'
import { TermView } from './term-view.mjs'
import { AsnNote } from '../core/ui-kit.mjs'

export const OpenWaitPane = {
  name: 'OpenWaitPane',
  components: { TermView, AsnNote },
  props: { friend: Object, friends: { type: Array, default: () => [] }, selfNode: String, api: Object, eventHub: Object, active: { type: Boolean, default: true } },
  emits: ['term'],
  setup(props, { emit }) {
    const { ref, computed, watch, onMounted, onBeforeUnmount } = Vue
    const state = ref(null), tick = ref(Date.now()), on = ref(false)
    const query = () => (props.api?.pane ? openWaitQuery(props.friend, props.selfNode) : null)
    const view = computed(() => openWaitView(props.friend, state.value, { friends: props.friends, now: tick.value }))
    const open = computed(() => on.value && Boolean(view.value.button))
    watch(open, v => emit('term', v))
    let busy = false, timer = 0
    async function probe() {
      if (!props.active) return   // 不在畫面上的分頁還掛著（v-show），不查；切回來馬上問一次
      tick.value = Date.now()
      const q = query()
      if (!q || busy) return
      busy = true
      const id = props.friend.id
      const next = await probeOpenWait(props.api, q, state.value, { after: props.friend.launchSince })
      busy = false
      if (props.friend?.id === id) state.value = next
    }
    // 計時器放在掛上之後：伺服器端渲染（測試）不會留下清不掉的計時器
    onMounted(() => { void probe(); timer = setInterval(() => void probe(), OPEN_WAIT_POLL_MS) })
    onBeforeUnmount(() => clearInterval(timer))
    watch(() => props.active, v => { if (v) void probe() })
    watch(() => props.friend?.id, () => { state.value = null; on.value = false; void probe() })
    return { state, view, on, open, plain }
  },
  template: `
<div v-if="view.show" class="pane term-pane open-wait" :class="{ 'term-pane-live': open }" :style="friend.pending || open ? null : { flex: 'none', height: 'auto' }">
  <div class="tp-head"><span v-if="friend.pending"><b>{{ plain(friend.nick) }}</b> <span class="term-state" v-if="view.label">{{ view.label }}</span></span><button v-if="view.button" class="aero-btn" type="button" style="margin-left: auto" :aria-pressed="open" @click="on = !on">{{ view.button }}</button></div>
  <asn-note v-if="view.note" style="padding: 4px 12px">{{ view.note }}</asn-note>
  <div class="tp-body" v-if="open"><term-view :key="state.pane.id" :api="api" :event-hub="eventHub" :id="state.pane.id" :name="state.pane.name" :active="active"></term-view></div>
</div>`,
}
