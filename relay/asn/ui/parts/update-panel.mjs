// 「更新」頁共用元件 AsnUpdatePanel 與版本記錄 AsnReleaseLog（#1763 C2，規格 U4）：電腦設定（lib/settings-panel.mjs）與手機設定（m.html）都用這兩個。
// 項目由 updateItems(caps, { selfInstall }) 產生，只用 F1 定好的能力名稱（shells/caps-*.mjs）：shellSelfUpdate＝這個平台的 ASN 會自己檢查、下載、安裝新版；
// 「自動檢查」與「立即檢查」都掛在它上面（lib/setting-needs.mjs 的 autoCheck、check-update），網頁版是 false，所以網頁不出現更新項目；沒有新增任何能力名稱。
// Play 版與自行安裝版的分支照舊：手機的 shellSelfUpdate 是 true，但 Play 安裝的版本不能自己更新，這件事要到執行時才知道（外殼的 selfUpdateEnabled，m.js 的 upd.enabled），
// 所以由殼把它當 selfInstall 傳進 updateItems：false 時項目只剩 'play'（畫「到 Play 商店更新」或原本那句說明）。判斷與文字都在 lib/play-update.mjs，沒有改。
// 這兩個元件只負責畫與發事件：不碰 Tauri、不存任何東西。勾選用 toggle（on）、檢查用 check、開 Play 商店用 open-play、版本記錄讀失敗的「重試」用 retry。
// 手機的勾選框原本是 v-model（只設 DOM 的 checked 屬性值、不寫 HTML 的 checked 屬性），改成 :checked 或 :checked.prop 都會讓 Vue 多寫一個 HTML 屬性 checked（為了表單重設），畫面雖然一樣但元素屬性不同；
// 為了零差異，手機這一條仍用 v-model（綁元件裡的本地副本 local，跟著 autoCheck 走）。電腦原本就是 :checked，照舊。
// 版面照殼的 data-layout（shells/platform-attrs.mjs）：split＝電腦（一張設定卡＋狀態）、stack＝手機（卡片，Play 版只有說明）。
// 這一張只搬不改：兩種版面的標籤、順序、字都跟搬家前逐字相同；樣式在 ui/parts/update-panel.css（原本散在 style.css／mobile.css 的 chlog、m-rel、upd-status 規則搬進來）。
import { AsnButton } from '../lib/ui-kit.mjs'
import { PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO, playNewText } from '../lib/play-update.mjs'
import { RETRY_LABEL } from '../lib/releases.mjs'

export const UPDATE_LAYOUTS = Object.freeze(['split', 'stack'])

// 這張能力表下有哪些項目（順序：自動檢查、立即檢查；Play 版只有一個 play）。token＝設定值清單與 setting-needs 裡的標記，測試用它比對 needs。
// selfInstall：這個版本能不能自己安裝新版（電腦一律 true；手機＝外殼的 selfUpdateEnabled，Play 安裝的是 false）。
export function updateItems(caps, { selfInstall = true } = {}) {
  if (caps?.shellSelfUpdate !== true) return []
  if (selfInstall === false) return [{ kind: 'play', key: 'play', token: 'play' }]
  return [
    { kind: 'toggle', key: 'autoCheck', token: 'autoCheck' },
    { kind: 'check', key: 'check', token: 'check-update' },
  ]
}

export const AsnUpdatePanel = {
  name: 'AsnUpdatePanel',
  components: { AsnButton },
  props: {
    items: { type: Array, default: () => [] },                                // updateItems(caps, …) 的結果；空的整塊不顯示
    layout: { type: String, default: 'split' },                               // split＝電腦、stack＝手機（填別的值一律當 split）
    autoCheck: { type: Boolean, default: false },                             // 「自動檢查」的現值：電腦是 st.autoCheck，手機是 prefs.autoUpdate
    checking: { type: Boolean, default: false },                              // 正在檢查（按鈕變灰；手機的字變「檢查中…」）
    busy: { type: Boolean, default: false },                                  // 正在安裝或下載（按鈕變灰）
    status: { type: Object, default: () => ({ tone: '', head: '', lines: [] }) },   // 電腦的狀態：{ tone, head, lines }
    manual: { type: String, default: '' },                                    // 手機按了「檢查更新」之後的一句結果
    play: { type: Object, default: () => ({ kind: 'unknown' }) },             // Play 版的畫面狀態（playUpdateView 的結果）：new／latest／unknown
  },
  emits: ['toggle', 'check', 'open-play'],
  setup(props) {
    const { computed } = globalThis.Vue
    const stack = computed(() => props.layout === 'stack')
    const lay = computed(() => (stack.value ? 'is-stack' : 'is-split'))
    const has = kind => props.items.some(i => i.kind === kind)
    const { ref, watch } = globalThis.Vue
    const local = ref(props.autoCheck)   // 手機勾選框的現值（v-model 用的本地副本，跟著 autoCheck 走）
    watch(() => props.autoCheck, v => { local.value = v })
    const playText = computed(() => (props.play.kind === 'new' ? playNewText(props.play.version) : ''))
    return { stack, lay, has, local, playText, PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO }
  },
  template: `<template v-if="!stack">
    <section v-if="has('toggle') || has('check')" class="set-card asn-update-card" :class="lay" aria-label="更新">
      <label v-if="has('toggle')" class="chk"><input type="checkbox" :checked="autoCheck" @change="$emit('toggle', $event.target.checked)" aria-label="自動檢查更新" /><span>自動檢查更新</span></label>
      <div v-if="has('check')" class="upd-row">
        <asn-button @click="$emit('check')" :disabled="checking || busy">立即檢查</asn-button>
        <div class="upd-status" :class="'tone-' + status.tone" role="status">
          <b>{{ status.head }}</b>
          <small v-for="(l, i) in status.lines" :key="i">{{ l }}</small>
        </div>
      </div>
    </section>
  </template>
  <template v-else>
    <div v-if="items.length" class="m-card m-form asn-update-card" :class="lay">
      <template v-if="has('toggle') || has('check')">
        <label v-if="has('toggle')" class="m-check"><input type="checkbox" v-model="local" @change="$emit('toggle', $event.target.checked)"> 自動檢查新版本</label>
        <asn-button v-if="has('check')" :disabled="checking || busy" @click="$emit('check')">{{ checking ? '檢查中…' : '檢查更新' }}</asn-button>
        <p class="m-note" v-if="manual" role="status">{{ manual }}</p>
      </template>
      <template v-else-if="has('play') && play.kind === 'new'">
        <p class="m-note" role="status">{{ playText }}</p>
        <asn-button @click="$emit('open-play')">{{ PLAY_BUTTON_LABEL }}</asn-button>
      </template>
      <p class="m-note" v-else-if="has('play') && play.kind === 'latest'" role="status">{{ PLAY_LATEST_TEXT }}</p>
      <p class="m-note" v-else-if="has('play')">{{ PLAY_NOTICE_NOT_AUTO }}</p>
    </div>
  </template>`,
}

export const AsnReleaseLog = {
  name: 'AsnReleaseLog',
  components: { AsnButton },
  props: {
    log: { type: Array, default: () => [] },                                  // 版本記錄條目：{ version, date, tag, lines }（buildLogView 的結果）
    note: { type: String, default: '' },                                      // 讀取中、讀不到、沒有資料的那一句；空字串就不顯示
    retry: { type: Boolean, default: false },                                 // 讀失敗時顯示「重試」
    layout: { type: String, default: 'split' },                               // split＝電腦、stack＝手機（填別的值一律當 split）
  },
  emits: ['retry'],
  setup(props) {
    const { computed } = globalThis.Vue
    const stack = computed(() => props.layout === 'stack')
    const lay = computed(() => (stack.value ? 'is-stack' : 'is-split'))
    return { stack, lay, RETRY_LABEL }
  },
  template: `<section v-if="!stack" class="asn-update-log" :class="lay" aria-label="版本更新記錄">
    <b>版本更新記錄</b>
    <p v-if="note" class="chlog-none" role="status">{{ note }}<asn-button level="text" v-if="retry" @click="$emit('retry')">{{ RETRY_LABEL }}</asn-button></p>
    <article v-for="e in log" :key="e.version" class="asn-update-log-item" :class="[lay, e.tag]">
      <header><span class="asn-update-log-ver" :class="lay">{{ e.version }}</span><span v-if="e.tag === 'current'" class="asn-update-log-tag" :class="lay">目前版本</span><span v-else-if="e.tag === 'update'" class="asn-update-log-tag upd" :class="lay">可更新</span><time v-if="e.date" :class="lay">{{ e.date }}</time></header>
      <ul><li v-for="(l, i) in e.lines" :key="i">{{ l }}</li></ul>
    </article>
  </section>
  <div v-else class="m-card m-form asn-update-log" :class="lay" aria-label="版本更新記錄">
    <b>版本更新記錄</b>
    <p class="m-note" v-if="note" role="status">{{ note }}</p>
    <asn-button v-if="retry" @click="$emit('retry')">{{ RETRY_LABEL }}</asn-button>
    <article class="asn-update-log-item" :class="lay" v-for="e in log" :key="e.version">
      <header><span class="asn-update-log-ver" :class="lay">{{ e.version }}</span><span class="asn-update-log-tag" :class="lay" v-if="e.tag === 'current'">目前版本</span><span class="asn-update-log-date" :class="lay" v-if="e.date">{{ e.date }}</span></header>
      <ul><li v-for="(l, i) in e.lines" :key="i">{{ l }}</li></ul>
    </article>
  </div>`,
}
