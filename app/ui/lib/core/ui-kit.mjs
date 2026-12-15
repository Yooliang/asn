// 共用畫面元件（#2105，規範見 docs/畫面規範.md；樣式在 ui/themes/base/kit.css）。電腦與手機共用同一份。
// 這個檔在 node 也要能載入（測試），所以 Vue 只在元件 setup 裡才取用。
import { subscribeTo } from './subscribers.mjs'

// ---------- 按鈕 ----------
export const BTN_LEVELS = Object.freeze(['primary', 'secondary', 'text'])
// 狀態只給規範裡的用途：danger（不可復原）、current（使用中，不能按）、busy（切換中，不能按）、blocked（不能做，不能按，原因寫在旁邊）、
// relogin（黃色，只給「重新登入」）
export const BTN_STATES = Object.freeze(['', 'danger', 'current', 'busy', 'blocked', 'relogin'])
const NOT_CLICKABLE = new Set(['current', 'busy', 'blocked'])

/** 按鈕的畫法：級別與狀態不合法一律退回 secondary／一般，不會畫出規範外的樣子。純函式，測試直接用 */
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

export const AsnActions = {
  name: 'AsnActions',
  template: `<div class="asn-actions"><slot></slot></div>`,
}

// ---------- 原位確認 ----------
// 只說「會發生什麼」；取消在左、同意並做這件事在右（主要鈕）。取消不呼叫任何後端，由呼叫端決定 no 要做什麼
export const CONFIRM_NO_DEFAULT = '取消'
export const AsnConfirm = {
  name: 'AsnConfirm',
  components: { AsnButton, AsnActions },
  props: {
    text: { type: String, required: true },
    yes: { type: String, required: true },
    no: { type: String, default: CONFIRM_NO_DEFAULT },
    busy: { type: Boolean, default: false },
    danger: { type: Boolean, default: false },   // 不可復原的動作（移除、刪除、結束）：同意鈕畫成危險（紅）
  },
  emits: ['yes', 'no'],
  template: `<div class="asn-confirm" :role="danger ? 'alert' : 'group'">
    <p class="asn-confirm-text">{{ text }}</p>
    <asn-actions>
      <asn-button level="secondary" :disabled="busy" @click="$emit('no')">{{ no }}</asn-button>
      <asn-button :level="danger ? 'secondary' : 'primary'" :state="danger ? 'danger' : ''" :disabled="busy" @click="$emit('yes')">{{ yes }}</asn-button>
    </asn-actions>
  </div>`,
}

// ---------- 狀態行 ----------
export const STATUS_KINDS = Object.freeze(['busy', 'ok', 'fail', 'empty', 'unreadable'])
export const STATUS_TEXT = Object.freeze({ loading: '正在讀取…', retry: '重試' })
/** 狀態行的畫法：種類不合法就當「空」；讀不到才有「重試」 */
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

// ---------- 提示（#2425，規範見 docs/畫面規範.md〈四之一、訊息與提示的位置〉） ----------
// 說的是「目前的狀況」：只有 info（一般說明）和 warn（要使用者處理）。warn 一定要附一個動作，沒有動作就不能用 warn。
// 動作的結果與這一區的資料狀態（空、讀不到）用 AsnStatus，不用這個。
export const NOTE_KINDS = Object.freeze(['info', 'warn'])
/** 提示的畫法：種類不合法退回 info；warn 沒有動作時 valid 是 false（元件會 console.warn，守門測試會擋）。純函式，測試直接用 */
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

// ---------- 結果提示（#2425 位置 D；規範見 docs/畫面規範.md〈四之一〉） ----------
// 剛做完的動作結果（封存、釘選滿、切換帳號…）：成功 4 秒、失敗 6 秒起（依字數延長到最多 12 秒，見 toastDuration）後自己消失，滑鼠停在上面暫停倒數，同一時間只有一則（新的取代舊的），也可以按「×」關掉。
// 種類沿用 AsnStatus 的 ok／fail；純資訊不用這個。電腦與手機都呼叫 showResult(kind, text, { at })，頁面根部各掛一個 <asn-toast>（單一元件）。
// 位置（二審原則：不准蓋到任何按得到的東西，只准蓋純文字）：
//   電腦：呼叫端用 at 說這個動作發生在哪一區——'chat'＝對話視窗，放在訊息區下緣、輸入區正上方（錨點是 data-toast-anchor="chat"）；
//   'list'＝名單頁，放在名單區下緣（錨點是 data-toast-anchor="list"，離搜尋框與分頁列最遠）。指定的那區看不到就改用另一區；都沒有就退回底部置中。
//   手機（#2604）：沒有「哪一區」可說（呼叫端不給 at），改找底部的控制項、把提示放在它的上方：
//   data-toast-anchor="sheet"＝底部浮層（抽屜、選單，整個浮層都是控制項，開著時優先）；"foot"＝頁面底部的控制項（輸入列、終端按鍵列、去處列、個人頁的狀態與個人訊息與登出、設備詳情的改名與移除）。
//   看得到的才算（畫面外的分頁、藏起來的不算）；同名的好幾個合起來當一個（上緣取最高的，個人頁的狀態、個人訊息、登出就是這樣合成一組）。
//   只有預設位置的提示會蓋到（或貼近）它時才移到它上方，錨點離預設位置很遠就不動（見 toastPlace）；一個都沒有才退回 kit.css 的 --toast-bottom（貼著底邊，line 外觀底部有分頁列時浮在它上方）。
// 失敗的原文由呼叫端先進 log，這裡只放白話一句。
export const TOAST_KINDS = Object.freeze(['ok', 'fail'])
export const TOAST_MS = Object.freeze({ ok: 4000, fail: 6000 })
export const TOAST_CLOSE = '關閉'
export const TOAST_FAIL_MAX_MS = 12000
/**
 * 停留多久（毫秒）：成功一律 4 秒（掃一眼就夠）；失敗 6 + max(0, ceil((字數 - 30) / 10)) 秒，上限 12 秒
 * （失敗的訊息要看完才知道怎麼處理，要給足時間讀）。字數用 [...text].length，中文一個字算 1。不認得的種類當失敗。純函式
 */
export function toastDuration(kind, text) {
  if (kind === 'ok') return TOAST_MS.ok
  const n = [...String(text ?? '').trim()].length
  return Math.min(TOAST_FAIL_MAX_MS, TOAST_MS.fail + Math.max(0, Math.ceil((n - 30) / 10)) * 1000)
}
/** 結果提示的畫法：種類不認得當失敗（不把問題畫成成功）。純函式，測試直接用 */
export function toastView(kind = 'ok') {
  const kindOk = TOAST_KINDS.includes(kind)
  const k = kindOk ? kind : 'fail'
  return { kind: k, kindOk, ms: TOAST_MS[k], classes: ['asn-toast', `k-${k}`], role: 'status' }
}

export const TOAST_AT = Object.freeze(['chat', 'list'])
export const TOAST_ABOVE = Object.freeze(['sheet', 'foot'])   // 手機的底部控制項錨點（上面的說明）：先看浮層，再看頁面底部
const TOAST_GAP = 8   // 貼著錨點下緣往上留的距離（像素）
const TOAST_LINE = 56   // 一行提示的高度（kit.css：上下留白加一行字與關閉鈕的最小高度）：量不到提示本身時的估計
const TOAST_DEFAULT_BOTTOM = 72   // 量不到提示在預設位置的方框時，假設它離底邊 72（kit.css 預設位置最高的情況：line 外觀浮在 58px 分頁列上方）
/** 手機現在看得到的高度：有 visualViewport 用它（鍵盤、縮放會讓它變小），沒有退回 innerHeight。提示與錨點的算法共用這一個，不各自讀 */
export function toastViewH(win = globalThis) {
  const h = win.visualViewport?.height
  return h > 0 ? h : win.innerHeight
}
/** 錨點方框看得到：有寬高，而且（手機）至少有一部分在畫面內——橫向排開的別頁、還沒捲到的、已經捲過的都不算 */
const toastSeen = (r, viewH, viewW) => !!r && r.width >= 1 && r.height >= 1 && r.top < viewH && r.bottom > 0 && r.left < (viewW > 0 ? viewW : Infinity) && r.right > 0
/**
 * 位置：給錨點的方框與視窗高度，回 { left, bottom, maxWidth }（都是 px 字串）；方框看不到（寬高 0）回 null。
 * 電腦（edge 'bottom'）：提示的下緣貼在錨點下緣往上 TOAST_GAP，水平置中在錨點內，寬度不超出錨點；'top'：貼上緣。
 * 手機（edge 'above'，#2604）：錨點是底部的控制項，提示放在它上方——只給 bottom（提示的下緣離錨點上緣 TOAST_GAP），左右與寬度照 kit.css
 * （置中、不超出畫面）；要再給視窗寬度 viewW，錨點在畫面外（手機的分頁是橫向排開的，別頁的錨點在畫面右邊）也算看不到。
 * 第 5 個參數 toast＝提示放在預設位置（kit.css 的 --toast-bottom）時的方框 { top, height }，AsnToast 量提示本身得來，多行的長提示 height 就是多行的高度：
 *   ① 要不要移位：預設位置的提示會蓋到錨點、或離錨點不到一個提示高度（錨點下緣比提示上緣高出的距離 < height）才移到錨點上方；
 *      錨點整個在那一帶的上面（例如內容很短的頁，關閉鈕停在畫面中間）就回 null，提示留在預設位置，不往上跳去蓋住內容。
 *      量提示本身而不寫死一個距離，是因為預設位置依外觀不同（line 外觀 72、其他貼底邊）、提示幾行也不同，用它自己的方框才會跟著走；
 *      沒給或量不到就用一行高加 line 外觀的 72 估（偏保守：寧可多移位，也不蓋住控制項）。
 *   ② 放不放得下：提示（實際高度）的上緣至少離畫面頂端 TOAST_GAP。錨點上方放不下（錨點上緣離頂端不到 height 加 2 個間距，例如橫放時占 85% 高的浮層、
 *      或很長的失敗訊息）就貼著畫面頂端，蓋住錨點最上面的一小段——失敗訊息要整則讀得到、按得到「×」，比不蓋住更要緊；絕不退回預設位置去蓋住底部的控制項。
 *      提示比畫面還高（連貼頂端都放不下）時改成上緣貼頂端（top），不再算 bottom，超出的是下面的字，上面的「×」仍看得到。
 *   ③ 只准往上、不准往下：已知預設位置時，算出的 bottom 至少等於預設位置的 bottom。錨點方框可能落在畫面底端（例如登出被底部分頁列遮住、方框 top 780、bottom 830），
 *      照錨點算會得到比預設位置更低的 bottom，提示反而往下掉去蓋住分頁列（agy 一審）；這種情況提示留在預設位置。①②之後的順序：先不低於預設，再不超出頂端（頂端優先，
 *      因為預設位置的提示本身若已超出頂端，就拉回畫面內）。
 * 純函式，測試直接用
 */
export function toastPlace(rect, viewH, edge = 'bottom', viewW = Infinity, toast = null) {
  if (!rect || !(rect.width >= 1) || !(rect.height >= 1) || !(viewH > 0)) return null
  if (edge === 'above') {
    const known = toast?.height >= 1 && Number.isFinite(toast.top)
    const h = known ? toast.height : TOAST_LINE
    const top = known ? toast.top : viewH - TOAST_DEFAULT_BOTTOM - TOAST_LINE
    if (!toastSeen(rect, viewH, viewW) || !(rect.bottom > top - h)) return null
    const room = viewH - h - TOAST_GAP   // bottom 的上限：再高上緣就離頂端不到 TOAST_GAP
    if (room < 0) return { top: `${TOAST_GAP}px`, bottom: 'auto' }
    const floor = known ? Math.max(0, Math.round(viewH - (top + h))) : 0   // 預設位置的 bottom：移位只准往上
    return { bottom: `${Math.min(room, Math.max(floor, Math.round(viewH - rect.top + TOAST_GAP)))}px` }
  }
  const left = `${Math.round(rect.left + rect.width / 2)}px`, maxWidth = `${Math.max(120, Math.round(rect.width - 2 * TOAST_GAP))}px`
  // 貼上緣（終端或對方畫面：上緣是較舊的輸出，不擋正在打字的那一行）：提示的上緣貼在錨點上緣往下 TOAST_GAP，往下長
  if (edge === 'top') return { left, top: `${Math.round(rect.top + TOAST_GAP)}px`, bottom: 'auto', maxWidth }
  return { left, bottom: `${Math.max(0, Math.round(viewH - rect.bottom + TOAST_GAP))}px`, maxWidth }
}
/**
 * 依 at 在目前畫面找錨點，回行內位置；找不到回 null（走 kit.css 的預設位置）。順序：
 *   ① 手機的底部浮層 sheet（開著時它蓋住底部，優先；電腦沒有這種錨點）
 *   ② 電腦：at 指定的那區（看不到就改找另一區）；手機沒給 at 就略過
 *   ③ 手機頁面底部的控制項 foot
 * 同一個名稱可能有好幾個（整合模式每個對話分頁各一個，沒作用中的藏起來；手機的分頁橫向排開，別頁的在畫面外），所以逐一看、只算看得到的（方框有寬高；手機的兩種還要在畫面內）。
 * 電腦的區錨點取第一個看得到的；手機的 sheet、foot 把看得到的合起來當一個——上緣取最高的（不是 DOM 裡第一個）、下緣取最低的：
 * 個人頁的「狀態、個人訊息、登出」分在表單卡裡外三處，提示要放在這一整組的上面，只掛第一個會蓋到下面兩個。
 * toast 是個函式，回提示在預設位置的方框（給 toastPlace 的第 5 個參數）；手機才會用到，要用才量、只量一次（量不到也算量過，不重量）。
 * 區錨點上的 data-toast-edge="top" 表示貼上緣（終端與對方畫面），沒有就貼下緣（訊息區、名單區）
 */
export function toastAnchorStyle(at, doc = globalThis.document, viewH = toastViewH(), viewW = globalThis.innerWidth, toast = null) {
  if (!doc?.querySelectorAll) return null
  let box   // undefined＝還沒量；量過（含量不到而得 null）就不再量，sheet 與 foot 各看一次也只量一次
  const above = name => {
    const seen = [...doc.querySelectorAll(`[data-toast-anchor="${name}"]`)].map(el => el.getBoundingClientRect()).filter(r => toastSeen(r, viewH, viewW))
    if (!seen.length) return null
    const [left, right, top, bottom] = [Math.min(...seen.map(r => r.left)), Math.max(...seen.map(r => r.right)), Math.min(...seen.map(r => r.top)), Math.max(...seen.map(r => r.bottom))]
    return toastPlace({ left, right, top, bottom, width: right - left, height: bottom - top }, viewH, 'above', viewW, box === undefined ? (box = toast?.() ?? null) : box)
  }
  const [sheet, foot] = TOAST_ABOVE
  const sheetPlace = above(sheet)
  if (sheetPlace) return sheetPlace
  if (TOAST_AT.includes(at)) {
    for (const name of [at, ...TOAST_AT.filter(a => a !== at)]) {
      for (const el of doc.querySelectorAll(`[data-toast-anchor="${name}"]`)) {
        const p = toastPlace(el.getBoundingClientRect(), viewH, el.getAttribute?.('data-toast-edge') === 'top' ? 'top' : 'bottom')
        if (p) return p
      }
    }
  }
  return above(foot)
}

let toastCur = { kind: 'ok', text: '', seq: 0, at: '' }
let toastTimer = null
let toastDeadline = 0   // 預定消失的時間（毫秒）
let toastLeft = -1      // 暫停時剩下的毫秒；不在暫停中＝-1
const toastSubs = new Set()
const toastEmit = () => { for (const f of toastSubs) f({ ...toastCur }) }
/** 目前顯示的那一則（沒有就是 text 空字串） */
export const currentResult = () => ({ ...toastCur })
/** 手動關掉 */
export function dismissResult() {
  globalThis.clearTimeout(toastTimer); toastTimer = null; toastLeft = -1
  if (!toastCur.text) return
  toastCur = { ...toastCur, text: '' }
  toastEmit()
}
/** 顯示一則結果；新的直接取代舊的並重新計時。沒有文字就什麼都不做 */
export function showResult(kind, text, { at = '' } = {}) {
  const t = typeof text === 'string' ? text.trim() : ''
  if (!t) return
  const v = toastView(kind)
  const ms = toastDuration(v.kind, t)
  globalThis.clearTimeout(toastTimer); toastLeft = -1
  toastCur = { kind: v.kind, text: t, seq: toastCur.seq + 1, at: TOAST_AT.includes(at) ? at : '' }
  toastDeadline = Date.now() + ms
  toastTimer = globalThis.setTimeout(dismissResult, ms)
  toastEmit()
}
/** 滑鼠停在提示上：暫停倒數，記下剩下的時間 */
export function pauseResult() {
  if (!toastCur.text || toastLeft >= 0) return
  globalThis.clearTimeout(toastTimer); toastTimer = null
  toastLeft = Math.max(0, toastDeadline - Date.now())
}
/** 滑鼠移開：接著剩下的時間倒數，不重新計時 */
export function resumeResult() {
  if (!toastCur.text || toastLeft < 0) return
  const ms = toastLeft
  toastLeft = -1
  toastDeadline = Date.now() + ms
  toastTimer = globalThis.setTimeout(dismissResult, ms)
}
const watchResult = subscribeTo(toastSubs)

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('asn-webview-reloaded', () => showResult('ok', '畫面剛剛停了，已重新載入'))
}

export const AsnToast = {
  name: 'AsnToast',
  setup() {
    const { ref, computed, onMounted, onBeforeUnmount } = globalThis.Vue
    const cur = ref(currentResult())
    let off = null
    onMounted(() => { cur.value = currentResult(); off = watchResult(v => { cur.value = v }) })
    onBeforeUnmount(() => { if (off) off() })
    const view = computed(() => toastView(cur.value.kind))
    // 出現時（與視窗大小改變時）量錨點的位置：電腦依 at 找區，手機找底部的控制項（toastAnchorStyle）；一個錨點都找不到就沒有行內位置，走 kit.css 的預設位置（底部置中）
    const place = ref(null)
    // 提示放在預設位置（kit.css）時的方框：暫時拿掉行內位置量一下再放回去（同一個同步動作，畫面不會閃）；還沒畫出來或量不到回 null，由 toastPlace 用估的
    const el = ref(null)
    const defaultBox = () => {
      const e = el.value
      if (!e?.getBoundingClientRect) return null
      const keep = e.style.cssText
      e.style.cssText = ''
      const r = e.getBoundingClientRect()
      e.style.cssText = keep
      return r.height >= 1 ? { top: r.top, height: r.height } : null
    }
    const replace = () => { place.value = cur.value.text ? toastAnchorStyle(cur.value.at, globalThis.document, toastViewH(), globalThis.innerWidth, defaultBox) : null }
    const { watch, nextTick } = globalThis.Vue
    watch(() => cur.value.seq, () => { replace(); void nextTick(replace) }, { immediate: true })
    onMounted(() => globalThis.addEventListener?.('resize', replace))
    onBeforeUnmount(() => globalThis.removeEventListener?.('resize', replace))
    // 滑鼠停在提示上就暫停倒數、移開接著剩下的時間；觸控沒有 hover（點一下也會送 pointerenter，所以只認滑鼠），不管
    const hoverIn = e => { if (e?.pointerType === 'mouse') pauseResult() }
    const hoverOut = e => { if (e?.pointerType === 'mouse') resumeResult() }
    return { cur, view, place, el, dismissResult, TOAST_CLOSE, hoverIn, hoverOut }
  },
  template: `<div v-if="cur.text" :key="cur.seq" ref="el" :class="view.classes" :role="view.role" :style="place" @pointerenter="hoverIn" @pointerleave="hoverOut"><span class="asn-toast-text">{{ cur.text }}</span><button type="button" class="asn-toast-close" :aria-label="TOAST_CLOSE" @click="dismissResult()">×</button></div>`,
}

// ---------- 「⋯」選單（#2111 ⑥） ----------
// 卡片右上角的更多動作：項目是動作說法（danger＝危險色，要走原位確認）；沒有項目就不畫「⋯」。點外面、按 Esc、選了項目都會收起
export const MORE_MENU_LABEL = '更多動作'
export function moreMenuItems(items) {
  return (Array.isArray(items) ? items : []).filter(i => i && typeof i.key === 'string' && i.key && typeof i.label === 'string' && i.label)
    .map(i => ({ key: i.key, label: i.label, danger: i.danger === true }))
}
export const AsnMoreMenu = {
  name: 'AsnMoreMenu',
  props: { items: { type: Array, default: () => [] }, label: { type: String, default: MORE_MENU_LABEL }, disabled: { type: Boolean, default: false } },
  emits: ['pick'],
  setup(props, { emit }) {
    const { ref, computed } = globalThis.Vue
    const open = ref(false)
    const list = computed(() => moreMenuItems(props.items))
    const toggle = () => { if (!props.disabled) open.value = !open.value }
    const close = () => { open.value = false }
    const pick = it => { open.value = false; emit('pick', it.key) }
    return { open, list, toggle, close, pick }
  },
  template: `<span class="asn-more" v-if="list.length" @keydown.esc="close">
    <button type="button" class="asn-more-btn" aria-haspopup="menu" :aria-expanded="open ? 'true' : 'false'" :aria-label="label" :disabled="disabled" @click="toggle">⋯</button>
    <span class="asn-more-back" v-if="open" @click="close"></span>
    <ul class="asn-more-list" role="menu" v-if="open"><li v-for="it in list" :key="it.key" role="none"><button type="button" role="menuitem" :class="['asn-more-item', { danger: it.danger }]" @click="pick(it)">{{ it.label }}</button></li></ul>
  </span>`,
}

export const UI_KIT = Object.freeze({ AsnButton, AsnSegmented, AsnActions, AsnConfirm, AsnStatus, AsnNote, AsnToast, AsnMoreMenu })
