// 共用浮層外殼（電腦、手機同一個出口，#1763 D1）：設定分類、指引內容、手機的重新登入抽屜都用它。
// 版面 layout 有兩種（來源：prop layout > provide 'asn:layout' > 'split'；值同 shells/platform-attrs.mjs 的 data-layout）：
//   split（電腦）：置中的對話框，有標題列與 ✕、Esc 能關、點外面（遮罩）能關、開啟時 focus 在對話框。
//     teleport 到 body、position:fixed、層級 --z-mask（#536）：不管在哪個元件裡打開，遮罩都蓋滿整個視窗，不會被所在容器的層級困住；內容可捲動。
//   stack（手機）：底部抽屜，輸出 div.m-ops > section.m-ops-panel（樣式在 mobile.css 與三套外觀，不加新 class、不 teleport、不加動畫）。
//     預設不畫 ✕、Esc 不關、點遮罩不關、不移動焦點；標題由內容自己畫（slot 裡的 h2），這裡只放 aria-label。
// 元件只負責通知：close(原因) 的原因是 'backdrop'｜'esc'｜'x'，關不關由呼叫端決定。
// 這個檔在 node 也要能載入（測試），所以 Vue 只在元件 setup／render 裡才取用。

// 純邏輯：這個按鍵要不要關閉對話框
export const closesDialog = e => e?.key === 'Escape' && !e.defaultPrevented

export const DIALOG_LAYOUTS = Object.freeze(['split', 'stack'])
export const DIALOG_ROLES = Object.freeze(['dialog', 'alertdialog'])
export const NO_LABEL_WARNING = '浮層沒有給 ariaLabel（也沒有 title），讀屏軟體念不出它是什麼'

/** 把 props 換成實際生效的設定。電腦（split）的預設值要跟舊版一模一樣：✕ 有、Esc 能關、點遮罩能關、開啟時 focus 在對話框（或 initialFocus 指的子元素）。
 *  focus 的規則：'none' 不動焦點；'panel' 聚焦浮層本身；其他字串當 CSS 選擇器，找不到就退回浮層本身。
 *  注意：focus 不准預設聚焦輸入框——重新登入抽屜第 3 步有密碼框，一聚焦手機就彈出鍵盤；要聚焦輸入框得由呼叫端明寫選擇器。 */
export function resolveDialog(p = {}, layoutFromContext = '') {
  const layout = DIALOG_LAYOUTS.includes(p.layout) ? p.layout : (DIALOG_LAYOUTS.includes(layoutFromContext) ? layoutFromContext : 'split')
  const stack = layout === 'stack'
  const pick = (v, d) => (v === undefined || v === null ? d : v)
  return {
    layout, stack,
    role: DIALOG_ROLES.includes(p.role) ? p.role : 'dialog',
    label: p.ariaLabel || p.title || '',
    showClose: pick(p.showClose, !stack),
    closeOnBackdrop: pick(p.closeOnBackdrop, !stack),
    closeOnEsc: pick(p.closeOnEsc, !stack),
    focus: pick(p.focus, stack ? 'none' : (p.initialFocus || 'panel')),
    restoreFocus: pick(p.restoreFocus, false),
  }
}

// 開啟時的焦點、Esc、關閉後還焦點；兩種版面共用
function useBehavior(cfg, emit, boxRef) {
  const { onMounted, onBeforeUnmount } = globalThis.Vue
  const onKey = e => { if (cfg().closeOnEsc && closesDialog(e)) { e.preventDefault(); emit('close', 'esc') } }
  let before = null
  onMounted(() => {
    const c = cfg()
    before = document.activeElement
    document.addEventListener('keydown', onKey, true)
    const box = boxRef.value
    if (c.focus === 'none' || !box) return
    const target = c.focus === 'panel' ? null : box.querySelector(c.focus)
    ;(target ?? box).focus()
  })
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKey, true)
    if (cfg().restoreFocus && before?.isConnected) before.focus?.()
  })
}

const SplitDialog = {
  props: { cfg: { type: Object, required: true }, title: { type: String, default: '' }, panelClass: { type: String, default: '' }, panelAttrs: { type: Object, default: () => ({}) } },
  emits: ['close'],
  setup(props, { emit }) {
    const { ref } = globalThis.Vue
    const box = ref(null)
    useBehavior(() => props.cfg, emit, box)
    return { box }
  },
  template: `<teleport to="body"><div class="dlg-back" @mousedown.self="cfg.closeOnBackdrop && $emit('close', 'backdrop')">
    <div class="dlg" :class="panelClass" ref="box" :role="cfg.role" aria-modal="true" :aria-label="cfg.label" tabindex="-1" v-bind="panelAttrs">
      <header class="dlg-head"><h3>{{ title }}</h3><button v-if="cfg.showClose" class="dlg-x" type="button" aria-label="關閉" title="關閉" @click="$emit('close', 'x')">✕</button></header>
      <div class="dlg-body"><slot></slot></div>
    </div>
  </div></teleport>`,
}

// 手機：用 render 函式而不用樣板，是為了讓 SSR 輸出不多出 slot 的 <!--[--> 註解，跟舊的抽屜逐位元組相同
const StackSheet = {
  props: { cfg: { type: Object, required: true }, maskClass: { type: String, default: '' }, panelClass: { type: String, default: '' }, panelAttrs: { type: Object, default: () => ({}) } },
  emits: ['close'],
  setup(props, { emit, slots }) {
    const { h, ref } = globalThis.Vue
    const box = ref(null)
    useBehavior(() => props.cfg, emit, box)
    return () => {
      const c = props.cfg
      const back = { class: props.maskClass ? 'm-ops ' + props.maskClass : 'm-ops' }
      if (c.closeOnBackdrop) back.onClick = e => { if (e.target === e.currentTarget) emit('close', 'backdrop') }
      const panel = { class: props.panelClass ? 'm-ops-panel ' + props.panelClass : 'm-ops-panel', role: c.role, 'aria-modal': 'true', 'aria-label': c.label, ref: box }
      if (c.focus !== 'none') panel.tabindex = -1
      return h('div', back, [h('section', { ...panel, ...props.panelAttrs }, slots.default?.())])
    }
  },
}

export const AsnDialog = {
  name: 'AsnDialog',
  props: {
    title: { type: String, default: '' },               // 電腦的標題列文字；手機不畫標題（內容自己畫），只當 aria-label 的備援
    initialFocus: { type: String, default: '' },        // 舊名，等於 focus 給選擇器（沒給或找不到就 focus 浮層本身）
    layout: { type: String, default: '' },              // 'split'｜'stack'；沒給就看 provide 'asn:layout'，再沒有就是 split
    ariaLabel: { type: String, default: '' },           // 沒給就用 title；兩個都沒有會警告
    role: { type: String, default: 'dialog' },          // 'dialog'｜'alertdialog'
    showClose: { type: Boolean, default: undefined },   // 標題列的 ✕（電腦預設畫、手機預設不畫）
    closeOnBackdrop: { type: Boolean, default: undefined },   // 點遮罩要不要通知關閉（電腦預設要、手機預設不要；危險或進行中的浮層別開）
    closeOnEsc: { type: Boolean, default: undefined },  // Esc 要不要通知關閉（電腦預設要、手機預設不要）
    focus: { type: String, default: undefined },        // 'none'｜'panel'｜選擇器；電腦預設 initialFocus 或 panel、手機預設 none
    restoreFocus: { type: Boolean, default: undefined },// 關掉時把焦點還給開之前的元素（兩邊預設都不還，跟舊版一樣）
    panelClass: { type: String, default: '' },          // 加在浮層本體的 class
    panelAttrs: { type: Object, default: () => ({}) },  // 加在浮層本體的屬性（例如 data-step）
    maskClass: { type: String, default: '' },           // 加在遮罩那一層的 class（手機重新登入抽屜原本就有 m-rl-mask）
  },
  emits: ['close'],
  setup(props, { emit, slots }) {
    const { h, inject } = globalThis.Vue
    const ctxLayout = inject('asn:layout', '')
    const cfg = () => resolveDialog(props, ctxLayout)
    if (!cfg().label) console.warn(NO_LABEL_WARNING)   // 缺 ariaLabel（也沒 title）就警告，免得浮層在讀屏軟體裡沒有名字
    return () => {
      const c = cfg()
      const common = { cfg: c, panelClass: props.panelClass, panelAttrs: props.panelAttrs, onClose: r => emit('close', r) }
      return c.stack
        ? h(StackSheet, { ...common, maskClass: props.maskClass }, slots)
        : h(SplitDialog, { ...common, title: props.title }, slots)
    }
  },
}
