export const closesDialog = e => e?.key === 'Escape' && !e.defaultPrevented

export const closeUnlessBusy = st => { if (!st.busy) st.open = false }

const opened = new Set()
const onTop = self => [...opened].filter(e => e.props.layout !== 'stack').at(-1) === self
export const dialogAbove = el => {
  const top = [...opened].filter(e => e.props.layout !== 'stack' && !e.closing).at(-1)
  return !!top && !top.box.value?.contains(el)
}

export const AsnDialog = {
  inheritAttrs: false,
  props: { title: { type: String, required: true }, initialFocus: { type: String, default: '' }, layout: { type: String, default: 'split' }, backdropClose: { type: Boolean, default: true } },
  emits: ['close'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount, ref } = globalThis.Vue
    const box = ref(null)
    const entry = { props, box, trigger: null, closing: false }
    const onKey = e => { if (onTop(entry) && closesDialog(e)) { e.preventDefault(); emit('close') } }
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
      let target = entry.trigger
      for (let guard = 0; target && guard < 20; guard++) {
        const host = [...opened].find(e => e.closing && e.box.value?.contains(target))
        if (!host) break
        target = host.trigger
      }
      if (target?.isConnected && target !== document.body && !target.disabled && !box.value?.contains(target)) target.focus?.()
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
