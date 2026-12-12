// 這個檔在 node 也要能載入（測試），所以 Vue 只在元件 setup 裡才取用。

// 純邏輯：這個按鍵要不要關閉對話框
export const closesDialog = e => e?.key === 'Escape' && !e.defaultPrevented

// 確認框的「取消／關閉」：st 是那個框的狀態（open、busy）；送出中不能關，其他時候關掉（功能列切換模型、名單右鍵切換模型、關閉終端視窗的確認框共用）
export const closeUnlessBusy = st => { if (!st.busy) st.open = false }

const opened = new Set()
const onTop = self => [...opened].filter(p => p.layout !== 'stack').at(-1) === self

export const AsnDialog = {
  inheritAttrs: false,
  props: { title: { type: String, required: true }, initialFocus: { type: String, default: '' }, layout: { type: String, default: 'split' }, backdropClose: { type: Boolean, default: true } },
  emits: ['close'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount, ref } = globalThis.Vue
    const box = ref(null)
    const onKey = e => { if (onTop(props) && closesDialog(e)) { e.preventDefault(); emit('close') } }
    onMounted(() => {
      opened.add(props)
      document.addEventListener('keydown', onKey, true)
      if (props.layout !== 'stack' || props.initialFocus) (box.value?.querySelector(props.initialFocus || ':not(*)') ?? box.value)?.focus()
    })
    onBeforeUnmount(() => {
      opened.delete(props)
      document.removeEventListener('keydown', onKey, true)
    })
    return { box }
  },
  template: `<div v-if="layout === 'stack'" class="m-ops" @click.self="backdropClose && $emit('close')">
    <section class="m-ops-panel" ref="box" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="title" :tabindex="initialFocus ? -1 : null" v-bind="$attrs"><slot></slot></section>
  </div>
  <teleport v-else to="body"><div class="dlg-back" @mousedown.self="backdropClose && $emit('close')">
    <div class="dlg" ref="box" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" v-bind="$attrs">
      <header class="dlg-head"><h3>{{ title }}</h3><button class="dlg-x" type="button" aria-label="關閉" title="關閉" @click="$emit('close')">✕</button></header>
      <div class="dlg-body"><slot></slot></div>
    </div>
  </div></teleport>`,
}
