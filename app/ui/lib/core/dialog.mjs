import { createSheetDrag, OFFSCREEN_PAD, SETTLE_MS } from './sheet-drag.mjs'

export const closesDialog = e => e?.key === 'Escape' && !e.defaultPrevented

export const closeUnlessBusy = st => { if (!st.busy) st.open = false }

const opened = new Set()
const onTop = self => [...opened].filter(e => !e.closing).at(-1) === self
const dialogAbove = el => {
  const top = [...opened].filter(e => !e.closing).at(-1)
  return !!top && !top.box.value?.contains(el)
}

const openConfirms = new Set()
const confirmShown = el => {
  if (!el?.isConnected) return false
  if (typeof getComputedStyle !== 'function') return true
  if (['hidden', 'collapse'].includes(getComputedStyle(el).visibility)) return false
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const s = getComputedStyle(n)
    if (n.hidden || s.display === 'none' || s.contentVisibility === 'hidden') return false
  }
  return true
}
const confirmIn = box => [...openConfirms].some(c => confirmShown(c.root.value) && box?.contains(c.root.value))
export const watchConfirmDismiss = (root, busy, cancel) => {
  const entry = { root, busy }
  const onKey = e => {
    if (busy() || e.key !== 'Escape' || e.defaultPrevented) return
    if ([...openConfirms].filter(c => confirmShown(c.root.value) && !c.busy()).at(-1) !== entry) return
    if (dialogAbove(root.value)) return
    e.preventDefault()
    e.stopPropagation()
    cancel()
  }
  const onBackdrop = e => e.target?.contains?.(root.value) && (e.target.classList?.contains('m-ops') || e.target.classList?.contains('dlg-back'))
  const onClick = e => {
    if (!confirmShown(root.value) || root.value.contains(e.target)) return
    if (onBackdrop(e)) e.stopPropagation()
    if (!busy()) cancel()
  }
  const onMouseDown = e => { if (confirmShown(root.value) && onBackdrop(e)) e.stopPropagation() }
  openConfirms.add(entry)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('mousedown', onMouseDown, true)
  return () => {
    openConfirms.delete(entry)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('mousedown', onMouseDown, true)
  }
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]'
const namedRadio = el => el.type === 'radio' && !!el.name
const hiddenIn = (el, box) => {
  for (let n = el; n && n !== box.parentElement; n = n.parentElement) if (n.hidden || getComputedStyle(n).display === 'none') return true
  return ['hidden', 'collapse'].includes(getComputedStyle(el).visibility)
}
const tabCandidates = box => [...box.querySelectorAll(FOCUSABLE)].filter(el => !el.disabled && el.tabIndex >= 0 && !hiddenIn(el, box))
const groupStop = (el, els) => { const group = els.filter(r => namedRadio(r) && r.name === el.name && r.form === el.form); return group.find(r => r.checked) ?? group[0] }
const tabStops = els => els.filter(el => !namedRadio(el) || el === groupStop(el, els))
const wrapTab = (e, box) => {
  const active = document.activeElement
  if (active && active !== document.body && !box.contains(active)) return
  const els = tabCandidates(box)
  const stops = tabStops(els)
  if (stops.length === 0) { e.preventDefault(); box.focus(); return }
  const at = stops.indexOf(active && namedRadio(active) && els.includes(active) ? groupStop(active, els) : active)
  const target = e.shiftKey ? (at <= 0 ? stops.at(-1) : null) : (at === -1 || at === stops.length - 1 ? stops[0] : null)
  if (!target) return
  e.preventDefault()
  target.focus()
}

export const AsnDialog = {
  inheritAttrs: false,
  props: { title: { type: String, required: true }, initialFocus: { type: String, default: '' }, layout: { type: String, default: 'split' }, backdropClose: { type: Boolean, default: true }, busy: { type: Boolean, default: false } },
  emits: ['close'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount, ref, nextTick } = globalThis.Vue
    const box = ref(null)
    const entry = { props, box, trigger: null, closing: false }
    const dy = ref(0)
    const phase = ref('')
    let leaving = false, timer = 0, gone = false
    const requestClose = () => { if (!props.busy && !leaving) emit('close') }
    const settleBack = () => { phase.value = 'settle'; dy.value = 0 }
    const drag = createSheetDrag({
      height: () => box.value?.offsetHeight ?? 0,
      busy: () => props.busy,
      onShift: v => { phase.value = 'drag'; dy.value = v },
      onSettle: (verdict, { reduced }) => {
        if (verdict !== 'close') return settleBack()
        leaving = true
        const done = () => {
          timer = 0
          emit('close')
          nextTick(() => { leaving = false; if (!gone) settleBack() })
        }
        phase.value = 'settle'
        dy.value = (box.value?.offsetHeight ?? 0) + OFFSCREEN_PAD
        if (reduced) return done()
        timer = setTimeout(done, SETTLE_MS)
      },
    })
    const onKey = e => { if (onTop(entry) && closesDialog(e) && !confirmIn(box.value)) { e.preventDefault(); requestClose() } }
    const onTab = e => { if (e.key === 'Tab' && !e.defaultPrevented && box.value && onTop(entry)) wrapTab(e, box.value) }
    onMounted(() => {
      for (const e of opened) if (e.closing && !e.box.value?.isConnected) opened.delete(e)
      opened.add(entry)
      document.addEventListener('keydown', onKey, true)
      document.addEventListener('keydown', onTab)
      entry.trigger = document.activeElement
      ;(box.value?.querySelector(props.initialFocus || ':not(*)') ?? box.value)?.focus()
    })
    onBeforeUnmount(() => {
      gone = true
      clearTimeout(timer)
      entry.closing = true
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('keydown', onTab)
      const now = document.activeElement
      if (now && now !== document.body && !box.value?.contains(now)) return
      let restoreTo = entry.trigger
      for (let guard = 0; restoreTo && guard < 20; guard++) {
        const host = [...opened].find(e => e.closing && e.box.value?.contains(restoreTo))
        if (!host) break
        restoreTo = host.trigger
      }
      if (restoreTo?.isConnected && restoreTo !== document.body && !restoreTo.disabled && !box.value?.contains(restoreTo)) restoreTo.focus?.()
    })
    return { box, dy, phase, drag, requestClose }
  },
  template: `<teleport to="body">
  <div v-if="layout === 'stack'" class="m-ops sheet" :class="{ 'is-drag': phase === 'drag', 'is-settle': phase === 'settle' }" :style="{ '--sheet-dy': dy + 'px' }" @click.self="backdropClose && requestClose()">
    <div class="m-ops-grip" aria-hidden="true" @pointerdown="drag.down" @pointermove="drag.move" @pointerup="drag.up" @pointercancel="drag.cancel" @touchstart.stop @touchmove.stop @touchend.stop><i></i></div>
    <section class="m-ops-panel" ref="box" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" v-bind="$attrs"><slot></slot></section>
  </div>
  <div v-else class="dlg-back" @mousedown.self="backdropClose && requestClose()">
    <div class="dlg" ref="box" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" v-bind="$attrs">
      <header class="dlg-head"><h3>{{ title }}</h3><button class="dlg-x" type="button" aria-label="關閉" title="關閉" @click="$emit('close')">✕</button></header>
      <div class="dlg-body"><slot></slot></div>
    </div>
  </div></teleport>`,
}
