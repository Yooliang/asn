export const closesDialog = e => e?.key === 'Escape' && !e.defaultPrevented

export const closeUnlessBusy = st => { if (!st.busy) st.open = false }

const opened = new Set()
const onTop = self => [...opened].filter(e => e.props.layout !== 'stack').at(-1) === self
const dialogAbove = el => {
  const top = [...opened].filter(e => e.props.layout !== 'stack' && !e.closing).at(-1)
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

export const AsnDialog = {
  inheritAttrs: false,
  props: { title: { type: String, required: true }, initialFocus: { type: String, default: '' }, layout: { type: String, default: 'split' }, backdropClose: { type: Boolean, default: true } },
  emits: ['close'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount, ref } = globalThis.Vue
    const box = ref(null)
    const entry = { props, box, trigger: null, closing: false }
    const onKey = e => { if (onTop(entry) && closesDialog(e) && !confirmIn(box.value)) { e.preventDefault(); emit('close') } }
    onMounted(() => {
      for (const e of opened) if (e.closing && !e.box.value?.isConnected) opened.delete(e)
      opened.add(entry)
      document.addEventListener('keydown', onKey, true)
      entry.trigger = document.activeElement
      ;(box.value?.querySelector(props.initialFocus || ':not(*)') ?? box.value)?.focus()
    })
    onBeforeUnmount(() => {
      entry.closing = true
      document.removeEventListener('keydown', onKey, true)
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
    return { box }
  },
  template: `<div v-if="layout === 'stack'" class="m-ops" @click.self="backdropClose && $emit('close')">
    <section class="m-ops-panel" ref="box" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" v-bind="$attrs"><slot></slot></section>
  </div>
  <teleport v-else to="body"><div class="dlg-back" @mousedown.self="backdropClose && $emit('close')">
    <div class="dlg" ref="box" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" v-bind="$attrs">
      <header class="dlg-head"><h3>{{ title }}</h3><button class="dlg-x" type="button" aria-label="關閉" title="關閉" @click="$emit('close')">✕</button></header>
      <div class="dlg-body"><slot></slot></div>
    </div>
  </div></teleport>`,
}
