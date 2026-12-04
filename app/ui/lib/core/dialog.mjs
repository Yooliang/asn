// 共用對話框：設定分類、指引內容都用它。✕、Esc、點外面（遮罩）都能關；內容可捲動。
// teleport 到 body、position:fixed、層級 --z-mask（#536）：不管在哪個元件裡打開（例如對話區的大按鈕區），遮罩都蓋滿整個視窗，
// 不會被所在容器的層級（stacking context）困住而只蓋住一部分；分離模式的窄名單視窗與整合主視窗都能用。
// 這個檔在 node 也要能載入（測試），所以 Vue 只在元件 setup 裡才取用。

// 純邏輯：這個按鍵要不要關閉對話框
export const closesDialog = e => e?.key === 'Escape' && !e.defaultPrevented

// 確認框的「取消／關閉」：st 是那個框的狀態（open、busy）；送出中不能關，其他時候關掉（功能列切換模型、名單右鍵切換模型、關閉終端視窗的確認框共用）
export const closeUnlessBusy = st => { if (!st.busy) st.open = false }

export const AsnDialog = {
  props: { title: { type: String, required: true }, initialFocus: { type: String, default: '' } },   // initialFocus：開啟時先 focus 的子元素（CSS 選擇器）；沒給或找不到就 focus 對話框本身
  emits: ['close'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount, ref } = globalThis.Vue
    const box = ref(null)
    const onKey = e => { if (closesDialog(e)) { e.preventDefault(); emit('close') } }
    onMounted(() => { document.addEventListener('keydown', onKey, true); (box.value?.querySelector(props.initialFocus || ':not(*)') ?? box.value)?.focus() })
    onBeforeUnmount(() => document.removeEventListener('keydown', onKey, true))
    return { box }
  },
  template: `<teleport to="body"><div class="dlg-back" @mousedown.self="$emit('close')">
    <div class="dlg" ref="box" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1">
      <header class="dlg-head"><h3>{{ title }}</h3><button class="dlg-x" type="button" aria-label="關閉" title="關閉" @click="$emit('close')">✕</button></header>
      <div class="dlg-body"><slot></slot></div>
    </div>
  </div></teleport>`,
}
