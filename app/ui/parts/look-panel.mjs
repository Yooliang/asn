import { BUBBLES, DP_MODES, MODES, TOOLBARS, TOOLBAR_LABEL, hasSideCol, msgLayout, normalizeMode, sideOf } from '../lib/roster/merge.mjs'
import { t } from '../lib/i18n/t.mjs'
import { SKINS, SKIN_LABEL } from '../lib/settings/skin.mjs'
import { FRAMES, FRAME_LABEL, isNativeFrame } from '../lib/settings/prefs.mjs'
import { GROUP_DIMS, PROJECT_DIM, ROW_LINES, TAB_DIMS, groupOptions, groupOrderRows, moveGroupOrder, normalizeRowLine, normalizeSortBy, projectGroupKey, rosterAtDefault, rosterResetPicks, shownGroupDim, sortByChoices, sortByUsedBy } from '../lib/roster/dims.mjs'
import { moveProjectOrder } from '../lib/roster/projects.mjs'
import { lookShows } from '../lib/settings/settings-cats.mjs'
import { settingNeeds } from '../lib/settings/setting-needs.mjs'
import { UI_SCALES, UI_SCALE_LABEL, normalizeUiScale } from '../lib/settings/ui-scale.mjs'
import { useStack } from './layout.mjs'
import { AsnToggle } from './setting-parts.mjs'
import { AsnActions, AsnButton, AsnHelp, AsnNote, AsnSegmented, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnListRow } from './device-list.mjs'

export const LOOK_LAYOUTS = Object.freeze(['split', 'stack'])

const LOOK_ALL = [
  { key: 'skin', label: '外觀' },
  { key: 'frame', label: '視窗外框' },
  { key: 'uiScale', label: '介面大小' },
  { key: 'mode', label: '視窗模式' },
  { key: 'dpMode', label: '頭像模式' },
  { key: 'toolbar', label: '工具列位置' },
  { key: 'bubble', label: '文字底色' },
  { key: 'tabDim', label: '分頁依' },
  { key: 'groupDim', label: '分組依' },
  { key: 'sortBy', label: '排序依' },
  { key: 'rowLine', get label() { return t('row_line.title') } },
]

export const LOOK_EVERYWHERE = Object.freeze(['skin', 'tabDim', 'groupDim', 'sortBy', 'rowLine'])

export function lookItems(caps, custom) {
  return LOOK_ALL
    .filter(i => LOOK_EVERYWHERE.includes(i.key) || (custom === true && settingNeeds(i.key).every(n => caps?.[n] === true)))
    .map(i => ({ key: i.key, label: i.label, token: i.key }))
}

export const LOOK_SHORT = Object.freeze({
  mode: { split: '分離', merged: '整合' },
  dpMode: { left: '左', right: '右', inline: '整合' },
  bubble: { none: '透明', color: '色彩', auto: '自動' },
})

export const LOOK_SKIN_SUB = Object.freeze({ aero: '玻璃與漸層', modern: '米白與青綠', line: '圓潤氣泡' })

const OPTIONS = {
  frame: () => FRAMES.map(v => ({ value: v, label: FRAME_LABEL[v] })),
  uiScale: () => UI_SCALES.map(v => ({ value: String(v), label: UI_SCALE_LABEL[v] })),
  mode: () => MODES.map(v => ({ value: v, label: LOOK_SHORT.mode[v] })),
  dpMode: () => DP_MODES.map(v => ({ value: v, label: LOOK_SHORT.dpMode[v] })),
  toolbar: () => TOOLBARS.map(v => ({ value: v, label: TOOLBAR_LABEL[v] })),
  bubble: () => BUBBLES.map(v => ({ value: v, label: LOOK_SHORT.bubble[v] })),
  tabDim: () => TAB_DIMS.map(d => ({ value: d.key, label: d.label })),
  rowLine: () => ROW_LINES.map(l => ({ value: l.key, label: l.label })),
}

export const AsnSkinPicker = {
  name: 'AsnSkinPicker',
  props: {
    skin: { type: String, default: '' },
  },
  emits: ['pick'],
  setup(props) {
    const { computed } = globalThis.Vue
    const cur = computed(() => props.skin || 'aero')
    return { cur, SKINS, SKIN_LABEL, LOOK_SKIN_SUB }
  },
  template: `<section class="asn-look-sec is-theme">
    <div class="asn-look-sec-top"><h3 class="asn-look-sec-h">主題</h3></div>
    <fieldset class="skin-pick asn-look-skin is-split" aria-label="外觀">
      <label v-for="k in SKINS" :key="k" class="skin-opt asn-look-skin-opt" :class="{ on: cur === k }">
        <span class="skin-mini" :class="'skin-mini-' + k" aria-hidden="true"><i></i><b></b></span>
        <input type="radio" name="skin" :value="k" :checked="cur === k" @change="$emit('pick', k)" />
        <span class="skin-opt-name">{{ SKIN_LABEL[k] }}</span><small class="skin-opt-sub">{{ LOOK_SKIN_SUB[k] }}</small>
        <span v-if="cur === k" class="asn-look-check" aria-hidden="true">✓</span>
      </label>
    </fieldset>
  </section>`,
}

export const LOOK_HELP = Object.freeze({
  uiScale: '按 Ctrl＋加號放大、Ctrl＋減號縮小、Ctrl＋0 回到 100%。',
  frame: '自訂＝ASN 自己畫的 Aero 風標題列與邊框（預設）；Windows 原生＝用作業系統的外框。改了所有視窗立刻換。',
  mode: '分離＝每位好友各一扇對話視窗；整合＝一個視窗，左邊名單、右邊上方一排對話分頁。切換時已開的對話會自動接上（視窗變分頁、分頁變視窗）。',
  dpMode: '頭像放哪裡。左／右＝對話區旁邊另有一欄大頭貼（對方在上、自己在下，欄旁箭頭可收合），訊息本身沒有頭像；整合＝頭像跟著每則訊息，對方靠左帶頭像、自己靠右，沒有側欄。預設：左。',
  toolbar: '對話裡那排工具鈕放在輸入框的上方或下方。預設：輸入框上方。',
  bubble: '訊息文字的底色。透明＝原樣（預設）；色彩＝每則訊息一個泡泡、雙方同一色；自動＝對方一色、自己一色。',
  tabDim: '名單切成幾頁。寬版的頁籤在名單左邊一列；窄版沒有左邊那一列，改在搜尋框左邊的選單挑一頁看。選「不分頁」時寬窄都是同一種單欄名單。',
  groupDim: '名單分成幾段，標題顯示段名與人數。',
  sortBy: '每一段裡夥伴的先後。最後對話＝最近有訊息的在上面（預設）；名字＝照名字；狀態＝活躍、閒置、離線，分頁依或分組依已經照狀態分時不能選。釘選的排在每一段前面，等你回應的夥伴仍排最先。',
  get rowLine() { return t('row_line.help') },
})
export const LOOK_GROUP_NOT_TAB = '不能與分頁依相同。'
export const LOOK_USED_BY_TAB = '已用在分頁依'
export const LOOK_OWN_DEVICE = '這台自己的設定'
export const LOOK_RESET = '還原預設'
export const LOOK_SORT_HELP_NO_TAB = '每一段裡夥伴的先後。最後對話＝最近有訊息的在上面（預設）；名字＝照名字；狀態＝活躍、閒置、離線，分組依已經照狀態分時不能選。釘選的排在每一段前面，等你回應的夥伴仍排最先。'
export const LOOK_RESET_DONE = '已經是預設'
export const LOOK_GROUP_ORDER = '組的先後'
export const LOOK_GROUP_ORDER_HELP = '名單裡各組的排列順序，用上下鈕調整，這台自己的設定。「待處理」那一組固定在最前面；這裡沒列到的組（像新出現的廠商）跟著原本在它上面的那一組。'
const LOOK_GROUP_ORDER_PROJECT = '「未分類」固定在專案後面。'
const LOOK_GROUP_ORDER_NO_PROJECT = '還沒有專案。在名單的對話上按右鍵（手機長按），選「移到專案」就能新增。'
export const LOOK_GROUP_ORDER_DEVICE = '各設備之間的先後照設備順序，在設備頁調整。'

const PREVIEW_OF = { win: ['frame', 'mode'], chat: ['dpMode', 'bubble'] }
const PREVIEW_LABEL = { win: '視窗預覽', chat: '頭像與文字預覽' }
const PREVIEW_CHAT = [
  { id: 1, kind: 'them', who: '夥伴', face: '友', text: '今天的版本發了嗎？' },
  { id: 2, kind: 'me', who: '我', face: '我', text: '發了，等你確認。' },
  { id: 3, kind: 'them', who: '夥伴', face: '友', text: '好，我來看。' },
]

export const AsnLookPreview = {
  name: 'AsnLookPreview',
  props: {
    kind: { type: String, default: 'win' },
    values: { type: Object, default: () => ({}) },
  },
  setup(props) {
    const { computed } = globalThis.Vue
    const native = computed(() => isNativeFrame(props.values.frame))
    const merged = computed(() => normalizeMode(props.values.mode) === 'merged')
    const inline = computed(() => !hasSideCol(props.values.dpMode))
    const side = computed(() => sideOf(props.values.dpMode))
    const msgs = computed(() => PREVIEW_CHAT.map(m => ({ ...m, ...msgLayout(m.kind, props.values) })))
    return { native, merged, inline, side, msgs, PREVIEW_LABEL }
  },
  template: `<div class="asn-look-shot" role="img" :aria-label="PREVIEW_LABEL[kind]">
    <template v-if="kind === 'win'">
      <div v-for="n in (merged ? 1 : 2)" :key="n" class="look-win" :class="[native ? 'is-native' : 'is-custom', merged ? 'is-merged' : 'is-split']">
        <div class="look-win-bar"><span class="look-win-name">ASN</span><i v-if="native">—</i><i v-if="native">▢</i><i class="look-win-x">✕</i></div>
        <div class="look-win-body">
          <div v-if="merged" class="look-win-list"><i></i><i></i><i></i><i></i></div>
          <div class="look-win-main">
            <div v-if="merged" class="look-win-tabs"><i class="is-on"></i><i></i></div>
            <div class="look-win-talk"><i></i><i></i></div>
          </div>
        </div>
      </div>
    </template>
    <div v-else class="look-chat" :class="[inline ? 'dp-inline' : 'look-side-' + side]">
      <div class="look-chat-log">
        <div v-for="m in msgs" :key="m.id" class="msg" :class="'al-' + m.align">
          <span v-if="m.avatar" class="look-face" :class="{ me: m.kind === 'me' }">{{ m.face }}</span>
          <div class="look-say"><small class="look-who">{{ m.who }}</small><span class="m-body" :class="'tone-' + m.tone">{{ m.text }}</span></div>
        </div>
      </div>
      <div v-if="!inline" class="look-chat-side">
        <span v-for="f in ['友', '我']" :key="f" class="look-side-one"><span class="look-face is-big" :class="{ me: f === '我' }">{{ f }}</span><i class="look-fold">{{ side === 'left' ? '‹' : '›' }}</i></span>
      </div>
    </div>
  </div>`,
}

export const AsnLookPanel = {
  name: 'AsnLookPanel',
  components: { AsnSkinPicker, AsnToggle, AsnActions, AsnButton, AsnSegmented, AsnHelp, AsnNote, AsnStatus, AsnLookPreview, AsnListRow },
  props: {
    items: { type: Array, default: () => [] },
    skin: { type: String, default: '' },
    values: { type: Object, default: () => ({}) },
    layout: { type: String, default: 'split' },
    usageBar: { type: Boolean, default: null },
  },
  emits: ['skin', 'pick', 'usage-bar'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const hasSkin = computed(() => props.items.some(i => i.key === 'skin'))
    const shown = computed(() => props.items.filter(i => i.key !== 'skin' && lookShows(props.skin, i.key)))
    const narrow = computed(() => props.layout === 'stack')
    const groupDim = computed(() => shownGroupDim({ ...props.values, narrow: narrow.value, skin: props.skin }))
    const valueOf = key => (key === 'groupDim' ? groupDim.value : key === 'sortBy' ? normalizeSortBy(props.values.sortBy) : key === 'rowLine' ? normalizeRowLine(props.values.rowLine) : key === 'uiScale' ? String(normalizeUiScale(props.values.uiScale)) : props.values[key])
    const groupChoices = () => {
      const free = (narrow.value ? GROUP_DIMS : groupOptions(props.values.tabDim, props.skin)).map(d => d.key)
      return GROUP_DIMS.map(d => ({ value: d.key, label: d.label, disabled: !free.includes(d.key), title: free.includes(d.key) ? '' : LOOK_USED_BY_TAB }))
    }
    const tabLimits = () => !narrow.value && lookShows(props.skin, 'tabDim')
    const sortChoices = () => sortByChoices(sortByUsedBy({ tabDim: tabLimits() ? props.values.tabDim : '', groupDim: groupDim.value }))
    const optionsOf = key => (key === 'groupDim' ? groupChoices() : key === 'sortBy' ? sortChoices() : OPTIONS[key]())
    const SECTIONS = [['名單', ['tabDim', 'groupDim', 'sortBy', 'rowLine']], ['視窗', ['frame', 'uiScale', 'mode'], 'win'], ['對話框設定', ['dpMode', 'toolbar', 'bubble'], 'chat']]
    const previewOf = (kind, items) => (kind && items.some(i => PREVIEW_OF[kind].includes(i.key)) ? kind : '')
    const sections = computed(() => SECTIONS.map(([title, keys, kind]) => {
      const items = shown.value.filter(i => keys.includes(i.key))
      return { title, items, roster: !kind, preview: previewOf(kind, items) }
    }).filter(x => x.items.length))
    const helpOf = key => (key === 'groupDim' && tabLimits() ? LOOK_HELP.groupDim + LOOK_GROUP_NOT_TAB : key === 'sortBy' && !tabLimits() ? LOOK_SORT_HELP_NO_TAB : LOOK_HELP[key])
    const resetKeys = items => items.map(o => o.key)
    const resetDone = items => rosterAtDefault(props.values, resetKeys(items), { skin: props.skin, narrow: narrow.value })
    const resetRoster = items => rosterResetPicks(resetKeys(items)).forEach(p => emit('pick', p))
    const projectList = computed(() => (Array.isArray(props.values.projects) ? props.values.projects : []))
    const orderRows = computed(() => groupOrderRows(groupDim.value, props.values.groupOrder, { rooms: narrow.value, projects: { list: projectList.value } }))
    const orderNote = computed(() => (groupDim.value === 'device' ? LOOK_GROUP_ORDER_DEVICE : groupDim.value === PROJECT_DIM ? (projectList.value.length ? LOOK_GROUP_ORDER_PROJECT : LOOK_GROUP_ORDER_NO_PROJECT) : ''))
    const moveOrder = (key, dir) => (groupDim.value === PROJECT_DIM ? emit('pick', { key: 'projectOrder', value: moveProjectOrder(projectList.value, key.slice(projectGroupKey('').length), dir) }) : emit('pick', { key: 'groupOrder', value: moveGroupOrder(groupDim.value, props.values.groupOrder, key, dir, { rooms: narrow.value }) }))
    return { narrow, hasSkin, shown, sections, optionsOf, valueOf, helpOf, resetDone, resetRoster, orderRows, orderNote, moveOrder, LOOK_OWN_DEVICE, LOOK_RESET, LOOK_RESET_DONE, LOOK_GROUP_ORDER, LOOK_GROUP_ORDER_HELP }
  },
  template: `<asn-skin-picker v-if="hasSkin" :skin="skin" @pick="k => $emit('skin', k)"></asn-skin-picker>
  <section v-for="sec in sections" :key="sec.title" class="asn-look-sec is-split">
    <div class="asn-look-sec-top">
      <h3 class="asn-look-sec-h">{{ sec.title }}</h3>
      <span v-if="sec.roster" class="asn-look-own">{{ LOOK_OWN_DEVICE }}</span>
    </div>
    <div v-for="o in sec.items" :key="o.key" class="asn-look-opt is-split" :class="{ 'is-tab-dim': o.key === 'tabDim' }" :style="'--look-chars:' + o.label.length"><span class="asn-look-opt-lab">{{ o.label }}</span>
      <asn-help :text="helpOf(o.key)" :label="o.label + '說明'"></asn-help>
      <asn-segmented :options="optionsOf(o.key)" :value="valueOf(o.key)" :label="o.label" @pick="v => $emit('pick', { key: o.key, value: v })"></asn-segmented>
      <asn-status v-if="values.prefFail?.at === o.key" kind="fail" :text="values.prefFail.text"></asn-status>
    </div>
    <div v-if="sec.preview" class="asn-look-prev"><span class="asn-look-opt-lab">預覽</span>
      <asn-look-preview :kind="sec.preview" :values="values"></asn-look-preview>
    </div>
    <div v-if="sec.roster" class="asn-look-opt is-split is-top" style="--look-chars:4"><span class="asn-look-opt-lab">{{ LOOK_GROUP_ORDER }}</span>
      <asn-help :text="LOOK_GROUP_ORDER_HELP" :label="LOOK_GROUP_ORDER + '說明'"></asn-help>
      <div class="asn-look-order">
        <ul :class="[narrow ? 'm-dv-list' : 'dv-list', 'asn-look-order-list']" v-if="orderRows.length" :aria-label="LOOK_GROUP_ORDER">
          <asn-list-row v-for="(r, i) in orderRows" :key="r.key" :layout="layout" class="asn-look-order-row">{{ r.label }}<template #action><asn-actions>
              <asn-button :disabled="i === 0" :title="i === 0 ? '已經在最上面' : '往上移'" :aria-label="r.label + '往上移'" @click="moveOrder(r.key, -1)">↑</asn-button>
              <asn-button :disabled="i === orderRows.length - 1" :title="i === orderRows.length - 1 ? '已經在最下面' : '往下移'" :aria-label="r.label + '往下移'" @click="moveOrder(r.key, 1)">↓</asn-button>
            </asn-actions></template>
          </asn-list-row>
        </ul>
        <asn-note v-if="orderNote">{{ orderNote }}</asn-note>
      </div>
    </div>
    <div v-if="sec.roster" class="asn-look-reset"><asn-button :disabled="resetDone(sec.items)" @click="resetRoster(sec.items)">{{ LOOK_RESET }}</asn-button><asn-note v-if="resetDone(sec.items)">{{ LOOK_RESET_DONE }}</asn-note></div>
  </section>
  <div v-if="usageBar !== null && usageBar !== undefined" class="m-card m-form asn-look-usage">
    <asn-toggle class="m-check asn-look-usage-row" :model-value="usageBar" @change="v => $emit('usage-bar', v)">
      <span class="asn-look-usage-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 17a7.5 7.5 0 1 1 15 0"/><path d="M12 17l3.6-4.6"/></svg></span>
      <span class="asn-look-usage-txt"><b>對話底部顯示用量列</b><span class="m-fine">關掉後從「⋯」→「用量」查看</span></span>
    </asn-toggle>
  </div>`,
}
