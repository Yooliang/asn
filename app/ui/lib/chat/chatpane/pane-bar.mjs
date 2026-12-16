import { barView, createBarStatus } from '../../status/bar-status.mjs'
import { notify, withdraw as unnotify } from '../../notice/notify.mjs'
import { barSink } from '../../notice/notify-sinks.mjs'

export const PANE_TELL = Symbol('paneTell')
const NO_TELL = Object.freeze({ tell: key => console.info('[ASN] 對話底部：這裡沒有底部條，不顯示', key), untell: () => {} })
export const usePaneTell = () => globalThis.Vue.inject(PANE_TELL, null) ?? NO_TELL

export function createTellHost({ record, usageOn, fid, onChange = () => {} }) {
  const bar = createBarStatus({ usageOn, record })
  bar.subscribe(onChange)
  const sinks = { C: barSink(bar) }
  const tell = (key, slots, ctx = {}) => notify(key, slots, { ...ctx, friendId: ctx.friendId ?? fid(), sinks })
  const untell = (key, ctx = {}) => unnotify(key, { ...ctx, friendId: ctx.friendId ?? fid(), sinks })
  return { bar, tell, untell }
}

export function usePaneBar({ props, emit }) {
  const { ref, computed, watch, onBeforeUnmount } = globalThis.Vue
  const tick = ref(0)
  const fid = () => props.friend?.id || ''
  const { bar, tell, untell } = createTellHost({
    usageOn: () => props.usageBar !== false,
    record: e => emit('bar-record', { ...e, friendId: e.friendId || props.friend?.id || '' }),
    fid,
  })
  const off = bar.subscribe(() => { tick.value++ })
  watch(() => props.friend?.id || '', id => { bar.setFriend(id) }, { immediate: true })
  watch(() => props.usageBar, () => { bar.refresh() })
  onBeforeUnmount(() => { off(); bar.dispose() })
  const say = o => bar.show({ ...o, friendId: o.friendId ?? fid() })
  globalThis.Vue.provide(PANE_TELL, { tell, untell })
  const barMsg = computed(() => { void tick.value; return bar.current() })
  return { bar, say, tell, untell, barMsg, fid }
}

export function useBarSources({ tell, untell, fid, opLine, voiceNote, voiceFail, showWaiting, visible, viewedLine }) {
  const { watch } = globalThis.Vue
  watch(() => (opLine.value ? [fid(), opLine.value.phase, opLine.value.text, opLine.value.record === true, opLine.value.seq ?? 0].join('\n') : ''), () => {
    const n = opLine.value
    if (!n) { untell('op_working'); return }
    tell(n.phase === 'failed' ? 'op_failed' : n.phase === 'done' ? 'op_done' : 'op_working', { text: n.text })
  }, { immediate: true })
  let seen = voiceNote.value
  watch(() => ((visible.value ? '1' : '0') + '\n' + fid() + '\n' + voiceNote.value), () => {
    const text = voiceNote.value
    const fresh = text !== seen
    seen = text
    if (!visible.value || !text) { untell('voice_plain'); return }
    tell(voiceFail.value ? 'voice_failed' : 'voice_plain', { text }, fresh ? {} : { record: false })
  }, { immediate: true })
  watch(() => (showWaiting.value ? fid() : ''), on => {
    if (on) tell('waiting_reply')
    else untell('waiting_reply')
  }, { immediate: true })
  watch(() => (viewedLine.value ? viewedLine.value.text + '\n' + viewedLine.value.tail : ''), () => {
    const v = viewedLine.value
    if (!v) { untell('being_viewed'); return }
    tell('being_viewed', { text: v.text }, { tail: v.tail, friendId: '' })
  }, { immediate: true })
}

/** 底部條的長相：有訊息畫訊息、沒有畫額度列；手機關掉額度列時整條不佔位 */
export function useBarLook({ props, barMsg, usageShown }) {
  const { computed } = globalThis.Vue
  return computed(() => barView({ message: barMsg.value, usageShown: usageShown.value, usageOn: props.usageBar !== false }))
}
