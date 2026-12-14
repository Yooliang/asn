// 「外觀」頁共用元件 AsnLookPanel（加外觀三選一 AsnSkinPicker）（#1763 C3，規格 U5）：電腦設定（lib/settings/settings-panel.mjs）與手機設定（m.html）都用這一個。
// 項目清單由 lookItems(caps, custom) 產生：外觀三選一每個平台都有；視窗外框…分組依這一組「自訂選項」只在 custom 為 true 時才有，
// custom 看設定值清單的平台欄（lib/settings/look-info.mjs 的 LOOK_CUSTOM），不是能力，所以不放 caps；視窗外框另外還要能力 desktopWindow（settingNeeds('frame')）。
// 依所選外觀用不到的選項整個藏起來（不是變灰，#1547，規則在 lib/settings/settings-cats.mjs 的 lookShows）；存檔的值不動。
// 這個元件只負責畫與發事件：不碰 Tauri、不存任何東西。選外觀發 skin（外觀代號）、其他選單發 pick（{ key, value }），由殼接到原本的函式
// （電腦 act('skin', k)、act(key, value)；手機 prefs.skin = k）。
// 版面照殼的 data-layout（shells/platform-attrs.mjs）：split＝電腦（外觀縮圖橫排在欄位組裡、選單一個一個）、stack＝手機（外觀放在一張卡裡直排）。
// 這一張只搬不改：標籤、選項、順序、字都跟搬家前逐字相同；沿用原本的 class（skin-pick、skin-opt、skin-mini、chk、set-sel、m-card、m-form、m-check），
// 另外加 asn-look-* 與 is-split／is-stack 當記號（沒有任何樣式選擇器用到），所以沒有 CSS 要搬。縮圖 skin-mini 本來就是兩邊共用。
import { BUBBLES, BUBBLE_LABEL, DP_LABEL, DP_MODES, MODES, MODE_LABEL, TOOLBARS, TOOLBAR_LABEL, hasSideCol, msgLayout, normalizeMode, sideOf } from '../lib/roster/merge.mjs'
import { SKINS, SKIN_LABEL } from '../lib/settings/skin.mjs'
import { FRAMES, FRAME_LABEL, isNativeFrame } from '../lib/settings/prefs.mjs'
import { DIMS, groupOptions } from '../lib/roster/dims.mjs'
import { lookShows } from '../lib/settings/settings-cats.mjs'
import { settingNeeds } from '../lib/settings/setting-needs.mjs'
import { useStack } from './layout.mjs'
import { AsnToggle } from './setting-parts.mjs'
import { AsnHelp, AsnSegmented } from '../lib/core/ui-kit.mjs'

export const LOOK_LAYOUTS = Object.freeze(['split', 'stack'])

// 畫面上的順序與標籤（照搬家前）。key 同時是設定值清單與 setting-needs 裡的標記（token）、也是 act 的 op 名
const LOOK_ALL = [
  { key: 'skin', label: '外觀' },
  { key: 'frame', label: '視窗外框' },
  { key: 'mode', label: '視窗模式' },
  { key: 'dpMode', label: '頭像模式' },
  { key: 'toolbar', label: '工具列位置' },
  { key: 'bubble', label: '文字底色' },
  { key: 'tabDim', label: '分頁依' },
  { key: 'groupDim', label: '分組依' },
]

/** 這張能力表、這個平台的「有沒有自訂選項」下有哪些項目（順序固定）。custom 必須明確是 true 才放行（沒傳＝只有外觀）。 */
export function lookItems(caps, custom) {
  return LOOK_ALL
    .filter(i => i.key === 'skin' || (custom === true && settingNeeds(i.key).every(n => caps?.[n] === true)))
    .map(i => ({ key: i.key, label: i.label, token: i.key }))
}

// 每個選單的選項（值、字）
const OPTIONS = {
  frame: () => FRAMES.map(v => ({ value: v, label: FRAME_LABEL[v] })),
  mode: () => MODES.map(v => ({ value: v, label: MODE_LABEL[v] })),
  dpMode: () => DP_MODES.map(v => ({ value: v, label: DP_LABEL[v] })),
  toolbar: () => TOOLBARS.map(v => ({ value: v, label: TOOLBAR_LABEL[v] })),
  bubble: () => BUBBLES.map(v => ({ value: v, label: BUBBLE_LABEL[v] })),
  tabDim: () => DIMS.map(d => ({ value: d.key, label: d.label })),
}

export const AsnSkinPicker = {
  name: 'AsnSkinPicker',
  props: {
    skin: { type: String, default: '' },                       // 目前的外觀（空的當 aero）
    layout: { type: String, default: 'split' },                // split＝電腦、stack＝手機（填別的值一律當 split）
  },
  emits: ['pick'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const stack = useStack(props)
    const cur = computed(() => props.skin || 'aero')
    // 手機版面的單選維持原本 v-model 的寫法（只改元素的勾選狀態、不寫 checked 屬性，畫面零差異）；選了送 pick，由殼寫 prefs.skin
    const model = computed({ get: () => cur.value, set: k => emit('pick', k) })
    return { stack, cur, model, SKINS, SKIN_LABEL }
  },
  template: `<fieldset v-if="!stack" class="skin-pick asn-look-skin is-split" aria-label="外觀">
    <legend>外觀</legend>
    <label v-for="k in SKINS" :key="k" class="skin-opt asn-look-skin-opt" :class="{ on: cur === k }">
      <span class="skin-mini" :class="'skin-mini-' + k" aria-hidden="true"><i></i><b></b></span>
      <span class="chk"><span v-if="cur === k" class="asn-look-check" aria-hidden="true">✓</span><input type="radio" name="skin" :value="k" :checked="cur === k" @change="$emit('pick', k)" /><span>{{ SKIN_LABEL[k] }}</span></span>
    </label>
  </fieldset>
  <div v-else class="m-card m-form skin-pick asn-look-skin is-stack" role="radiogroup" aria-label="外觀">
    <label v-for="k in SKINS" :key="k" class="m-check skin-opt asn-look-skin-opt" :class="{ on: cur === k }">
      <span class="skin-mini" :class="'skin-mini-' + k" aria-hidden="true"><i></i><b></b></span>
      <span v-if="cur === k" class="asn-look-check" aria-hidden="true">✓</span><input type="radio" name="skin" :value="k" v-model="model"> {{ SKIN_LABEL[k] }}
    </label>
  </div>`,
}

export const LOOK_DESKTOP_ONLY = Object.freeze({ tag: '僅電腦版', help: '這些設定只有電腦版有，手機沒有。' })

export const LOOK_HELP = Object.freeze({
  frame: '自訂＝ASN 自己畫的 Aero 風標題列與邊框（預設）；Windows 原生＝用作業系統的外框。改了所有視窗立刻換。',
  mode: '分離＝每位好友各一扇對話視窗；整合＝一個視窗，左邊名單、右邊上方一排對話分頁。切換時已開的對話會自動接上。',
  dpMode: '左／右＝對話區旁邊另有一欄大頭貼（對方在上、自己在下，可收合）；整合＝頭像跟著每則訊息，對方靠左帶頭像、自己靠右。預設：左。',
  toolbar: '對話裡那排工具鈕放在輸入框的上方或下方。預設：輸入框上方。',
  bubble: '透明＝原樣（預設）；色彩＝每則訊息一個泡泡、雙方同一色；自動＝對方一色、自己一色。',
  tabDim: '名單切成幾頁，頁籤在名單左邊一列。',
  groupDim: '頁內再分幾段，標題顯示段名與人數。',
})
export const LOOK_GROUP_NOT_TAB = '不能與分頁依相同。'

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
          <span v-if="m.avatar" class="look-face">{{ m.face }}</span>
          <div class="look-say"><small class="look-who">{{ m.who }}</small><span class="m-body" :class="'tone-' + m.tone">{{ m.text }}</span></div>
        </div>
      </div>
      <div v-if="!inline" class="look-chat-side">
        <span v-for="f in ['友', '我']" :key="f" class="look-side-one"><span class="look-face is-big">{{ f }}</span><i class="look-fold">{{ side === 'left' ? '‹' : '›' }}</i></span>
      </div>
    </div>
  </div>`,
}

export const AsnLookPanel = {
  name: 'AsnLookPanel',
  components: { AsnSkinPicker, AsnToggle, AsnSegmented, AsnHelp, AsnLookPreview },
  props: {
    items: { type: Array, default: () => [] },
    skin: { type: String, default: '' },
    values: { type: Object, default: () => ({}) },
    layout: { type: String, default: 'split' },
    usageBar: { type: Boolean, default: null },
  },
  emits: ['skin', 'pick', 'usage-bar'],
  setup(props) {
    const { computed } = globalThis.Vue
    const hasSkin = computed(() => props.items.some(i => i.key === 'skin'))
    const shown = computed(() => props.items.filter(i => i.key !== 'skin' && lookShows(props.skin, i.key, props.layout === 'stack')))
    const optionsOf = key => (key === 'groupDim' ? groupOptions(props.values.tabDim, props.skin).map(d => ({ value: d.key, label: d.label })) : OPTIONS[key]())
    const SECTIONS = [['視窗', ['frame', 'mode'], 'win'], ['頭像、工具列與文字', ['dpMode', 'toolbar', 'bubble'], 'chat'], ['名單', ['tabDim', 'groupDim']]]
    const previewOf = (kind, items) => (kind && items.some(i => PREVIEW_OF[kind].includes(i.key)) ? kind : '')
    const sections = computed(() => SECTIONS.map(([title, keys, kind]) => {
      const items = shown.value.filter(i => keys.includes(i.key))
      return { title, items, desktopOnly: !!kind, preview: previewOf(kind, items) }
    }).filter(x => x.items.length))
    const helpOf = key => (key === 'groupDim' && lookShows(props.skin, 'tabDim') ? LOOK_HELP.groupDim + LOOK_GROUP_NOT_TAB : LOOK_HELP[key])
    return { hasSkin, shown, sections, optionsOf, helpOf, LOOK_DESKTOP_ONLY }
  },
  template: `<asn-skin-picker v-if="hasSkin" :skin="skin" :layout="layout" @pick="k => $emit('skin', k)"></asn-skin-picker>
  <section v-for="sec in sections" :key="sec.title" class="asn-look-sec is-split">
    <div class="asn-look-sec-top">
      <h3 class="asn-look-sec-h">{{ sec.title }}</h3>
      <template v-if="sec.desktopOnly"><span class="asn-look-only">{{ LOOK_DESKTOP_ONLY.tag }}</span><asn-help :text="LOOK_DESKTOP_ONLY.help" :label="LOOK_DESKTOP_ONLY.tag + '說明'"></asn-help></template>
    </div>
    <div v-for="o in sec.items" :key="o.key" class="asn-look-opt is-split"><span class="asn-look-opt-lab">{{ o.label }}</span>
      <asn-help :text="helpOf(o.key)" :label="o.label + '說明'"></asn-help>
      <asn-segmented :options="optionsOf(o.key)" :value="values[o.key]" :label="o.label" @pick="v => $emit('pick', { key: o.key, value: v })"></asn-segmented>
    </div>
    <div v-if="sec.preview" class="asn-look-prev"><span class="asn-look-opt-lab">預覽</span>
      <asn-look-preview :kind="sec.preview" :values="values"></asn-look-preview>
    </div>
  </section>
  <div v-if="usageBar !== null && usageBar !== undefined" class="m-card m-form asn-look-usage">
    <asn-toggle class="m-check asn-look-usage-row" :model-value="usageBar" @change="v => $emit('usage-bar', v)">
      <span class="asn-look-usage-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 17a7.5 7.5 0 1 1 15 0"/><path d="M12 17l3.6-4.6"/></svg></span>
      <span class="asn-look-usage-txt"><b>對話底部顯示用量列</b><span class="m-fine">關掉後從「⋯」→「用量」查看</span></span>
    </asn-toggle>
  </div>`,
}
