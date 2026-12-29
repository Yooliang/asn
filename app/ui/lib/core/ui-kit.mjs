import { watchConfirmDismiss } from './dialog.mjs'


export const BTN_LEVELS = Object.freeze(['primary', 'secondary', 'text'])
export const BTN_STATES = Object.freeze(['', 'danger', 'current', 'busy', 'blocked', 'relogin'])
const NOT_CLICKABLE = new Set(['current', 'busy', 'blocked'])

export function btnView({ level = 'secondary', state = '', disabled = false } = {}) {
  const lv = BTN_LEVELS.includes(level) ? level : 'secondary'
  const st = BTN_STATES.includes(state) ? state : ''
  const off = disabled === true || NOT_CLICKABLE.has(st)
  return { classes: ['asn-btn', `lv-${lv}`, ...(st ? [`st-${st}`] : [])], disabled: off, level: lv, state: st }
}

export const AsnButton = {
  name: 'AsnButton',
  props: {
    level: { type: String, default: 'secondary' },
    state: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    fixed: { type: Boolean, default: false },   // 設備列上的固定尺寸（電腦 92、手機 100 寬）
    type: { type: String, default: 'button' },
  },
  emits: ['click'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const view = computed(() => btnView(props))
    const classes = computed(() => (props.fixed ? [...view.value.classes, 'fixed'] : view.value.classes))
    const onClick = e => { if (!view.value.disabled) emit('click', e) }
    return { view, classes, onClick }
  },
  template: `<button :type="type" :class="classes" :disabled="view.disabled" :aria-busy="view.state === 'busy' ? 'true' : null" @click="onClick"><slot></slot></button>`,
}

export function segView(options, value) {
  const list = Array.isArray(options) ? options.filter(o => o && typeof o.value === 'string') : []
  return list.map(o => ({ value: o.value, label: String(o.label ?? o.value), checked: o.value === value, ...(o.disabled ? { disabled: true, title: String(o.title ?? '') } : {}) }))
}

export const AsnSegmented = {
  name: 'AsnSegmented',
  props: {
    options: { type: Array, default: () => [] },
    value: { type: String, default: '' },
    label: { type: String, default: '' },
  },
  emits: ['pick'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const items = computed(() => segView(props.options, props.value))
    return { items, pick: v => emit('pick', v) }
  },
  template: `<span class="asn-segmented" role="radiogroup" :aria-label="label"><button v-for="o in items" :key="o.value" type="button" class="asn-btn asn-seg" :class="{ 'is-on': o.checked }" role="radio" :aria-checked="o.checked ? 'true' : 'false'" :data-value="o.value" :disabled="o.disabled" :title="o.title || null" @click="pick(o.value)">{{ o.label }}</button></span>`,
}

export const AsnIconSegmented = {
  name: 'AsnIconSegmented',
  props: {
    options: { type: Array, default: () => [] },
    value: { type: String, default: '' },
    label: { type: String, default: '' },
  },
  emits: ['pick'],
  template: `<span class="asn-icon-seg" role="group" :aria-label="label"><button v-for="o in options" :key="o.value" type="button" class="asn-btn asn-iseg" :class="{ 'is-on': o.value === value }" :aria-pressed="o.value === value ? 'true' : 'false'" :aria-label="o.label" :title="o.label" :data-value="o.value" @click="$emit('pick', o.value)"><slot name="icon" :option="o"></slot></button></span>`,
}

export const AsnActions = {
  name: 'AsnActions',
  template: `<div class="asn-actions"><slot></slot></div>`,
}

export const CONFIRM_NO_DEFAULT = '取消'
export const AsnConfirm = {
  name: 'AsnConfirm',
  components: { AsnButton, AsnActions },
  props: {
    text: { type: String, required: true },
    yes: { type: String, required: true },
    no: { type: String, default: CONFIRM_NO_DEFAULT },
    busy: { type: Boolean, default: false },
    yesOff: { type: Boolean, default: false },
    danger: { type: Boolean, default: false },
  },
  emits: ['yes', 'no'],
  setup(props, { emit }) {
    const { onMounted, onBeforeUnmount, ref } = globalThis.Vue
    const root = ref(null)
    let stop = null
    onMounted(() => { stop = watchConfirmDismiss(root, () => props.busy, () => emit('no')); root.value?.scrollIntoView?.({ block: 'nearest' }) })
    onBeforeUnmount(() => stop?.())
    return { root }
  },
  template: `<div class="asn-confirm" ref="root" :role="danger ? 'alert' : 'group'">
    <p class="asn-confirm-text">{{ text }}</p>
    <asn-actions>
      <asn-button level="secondary" :disabled="busy" @click="$emit('no')">{{ no }}</asn-button>
      <asn-button :level="danger ? 'secondary' : 'primary'" :state="danger ? 'danger' : ''" :disabled="busy || yesOff" @click="$emit('yes')">{{ yes }}</asn-button>
    </asn-actions>
  </div>`,
}

export const STATUS_KINDS = Object.freeze(['busy', 'ok', 'warn', 'fail', 'empty', 'unreadable'])
export const STATUS_TEXT = Object.freeze({ loading: '正在讀取…', retry: '重試' })
export function statusView({ kind = 'empty', retry = false } = {}) {
  const k = STATUS_KINDS.includes(kind) ? kind : 'empty'
  return { kind: k, classes: ['asn-status', `k-${k}`], spin: k === 'busy', retry: k === 'unreadable' && retry === true }
}

export const AsnStatus = {
  name: 'AsnStatus',
  components: { AsnButton },
  props: {
    kind: { type: String, default: 'empty' },
    text: { type: String, default: '' },
    retry: { type: Boolean, default: false },   // 讀不到時是否附「重試」文字鈕
  },
  emits: ['retry'],
  setup(props) {
    const { computed } = globalThis.Vue
    const view = computed(() => statusView(props))
    return { view, STATUS_TEXT }
  },
  template: `<p :class="view.classes" role="status"><span v-if="view.spin" class="asn-spin" aria-hidden="true"></span><span>{{ text || (view.kind === 'busy' ? STATUS_TEXT.loading : '') }}</span><asn-button v-if="view.retry" class="asn-status-retry" level="text" @click="$emit('retry')">{{ STATUS_TEXT.retry }}</asn-button></p>`,
}

export const NOTE_KINDS = Object.freeze(['info', 'warn'])
export function noteView(kind = 'info', hasAction = false, banner = false) {
  const kindOk = NOTE_KINDS.includes(kind)
  const k = kindOk ? kind : 'info'
  const action = hasAction === true
  return {
    kind: k, kindOk, banner: banner === true, action,
    classes: ['asn-note', `asn-note-${k}`, ...(banner === true ? ['asn-note-banner'] : [])],
    role: k === 'warn' ? 'status' : 'note',
    valid: kindOk && (k !== 'warn' || action),
  }
}

export const AsnNote = {
  name: 'AsnNote',
  components: { AsnButton },
  props: {
    kind: { type: String, default: 'info' },
    banner: { type: Boolean, default: false },    // 橫幅版（位置 C：視窗頂端、整列寬）
    actionLabel: { type: String, default: '' },   // 動作文字鈕；要別的動作內容就用 action 插槽
  },
  emits: ['action'],
  setup(props, { slots }) {
    const { onMounted, onUpdated } = globalThis.Vue
    // slots 不是響應式的，不能用 computed 包：每次畫面重畫都重新判斷有沒有動作（有條件的 #action 插槽才會跟著出現／消失）
    const view = () => noteView(props.kind, !!slots.action || props.actionLabel !== '', props.banner)
    // 掛載與更新後檢查；同一句話不重複吵（狀況沒變就不再警告）
    let last = ''
    const check = () => {
      const v = view()
      const msg = !v.kindOk ? `AsnNote：不認得的種類「${props.kind}」，改用 info`
        : !v.valid ? 'AsnNote：warn 一定要附一個動作（actionLabel 或 action 插槽）' : ''
      if (msg && msg !== last) console.warn(msg)
      last = msg
    }
    onMounted(check)
    onUpdated(check)
    return { view }
  },
  template: `<p :class="view().classes" :role="view().role"><span class="asn-note-text"><slot></slot></span><span class="asn-note-action" v-if="view().action"><slot name="action"><asn-button level="text" @click="$emit('action', $event)">{{ actionLabel }}</asn-button></slot></span></p>`,
}

// ---------- 「？」說明鈕（#2983；規範見 docs/畫面規範.md 2-1 的例外） ----------
// 不能按的原因、或整頁的補充說明收在「？」裡：點一下在下面出一行，再點收起。要使用者去做事的提醒用 AsnNote 常駐。
export const AsnHelp = {
  name: 'AsnHelp',
  components: { AsnNote },
  props: {
    text: { type: String, required: true },           // 點開後的那一句
    label: { type: String, default: '為什麼不能按' },  // 給螢幕報讀的鈕名
  },
  setup() { return { open: globalThis.Vue.ref(false) } },
  template: `<button type="button" class="asn-help" :aria-label="label" :aria-expanded="open ? 'true' : 'false'" @click="open = !open">？</button><asn-note v-if="open">{{ text }}</asn-note>`,
}

export const TIP_ALIGNS = Object.freeze(['center', 'end'])
export const AsnHoverTip = {
  name: 'AsnHoverTip',
  props: {
    id: { type: String, required: true },
    text: { type: String, default: '' },
    align: { type: String, default: 'center', validator: v => TIP_ALIGNS.includes(v) },
  },
  setup(props) { return { cls: () => ['asn-hover-tip', `at-${TIP_ALIGNS.includes(props.align) ? props.align : 'center'}`] } },
  template: `<span :class="cls()" :id="id" role="tooltip">{{ text }}</span>`,
}

export const MORE_MENU_LABEL = '更多動作'
export function moreMenuItems(items) {
  return (Array.isArray(items) ? items : []).filter(i => i && typeof i.key === 'string' && i.key && typeof i.label === 'string' && i.label)
    .map(i => ({ key: i.key, label: i.label, danger: i.danger === true, disabled: i.disabled === true, reason: typeof i.reason === 'string' ? i.reason : '' }))
}
export const AsnMoreMenu = {
  name: 'AsnMoreMenu',
  props: { items: { type: Array, default: () => [] }, label: { type: String, default: MORE_MENU_LABEL }, disabled: { type: Boolean, default: false }, disabledWhy: { type: String, default: '' } },
  emits: ['pick'],
  setup(props, { emit }) {
    const { ref, computed, watch, onBeforeUnmount } = globalThis.Vue
    const open = ref(false)
    const list = computed(() => moreMenuItems(props.items))
    const toggle = () => { if (!props.disabled) open.value = !open.value }
    const close = () => { open.value = false }
    const pick = it => { if (it.disabled) return; open.value = false; emit('pick', it.key) }
    const onKey = e => { if (e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation() } }
    const quiet = () => globalThis.window?.removeEventListener('keydown', onKey, true)
    watch(open, on => { quiet(); if (on) globalThis.window?.addEventListener('keydown', onKey, true) }, { flush: 'sync' })
    onBeforeUnmount(quiet)
    return { open, list, toggle, close, pick }
  },
  template: `<span class="asn-more" v-if="list.length">
    <button type="button" class="asn-more-btn" aria-haspopup="menu" :aria-expanded="open ? 'true' : 'false'" :aria-label="disabled && disabledWhy ? label + '（' + disabledWhy + '）' : label" :title="disabled && disabledWhy ? disabledWhy : undefined" :disabled="disabled" @click="toggle">⋯</button><small class="asn-why" v-if="disabled && disabledWhy">{{ disabledWhy }}</small>
    <span class="asn-more-back" v-if="open" @click="close"></span>
    <ul class="asn-more-list" role="menu" v-if="open"><li v-for="it in list" :key="it.key" role="none"><button type="button" role="menuitem" :class="['asn-more-item', { danger: it.danger }]" :disabled="it.disabled" @click="pick(it)">{{ it.label }}<small class="asn-why" v-if="it.disabled && it.reason">{{ it.reason }}</small></button></li></ul>
  </span>`,
}

export const UI_KIT = Object.freeze({ AsnButton, AsnSegmented, AsnIconSegmented, AsnActions, AsnConfirm, AsnStatus, AsnNote, AsnMoreMenu })
