// 「更新」頁共用元件 AsnUpdatePanel 與版本記錄 AsnReleaseLog（#1763 C2，規格 U4）：電腦設定（lib/settings/settings-panel.mjs）與手機設定（m.html）都用這兩個。
// 電腦的項目由 updateItems(caps) 產生，只用 F1 定好的能力名稱（shells/caps-*.mjs）：shellSelfUpdate＝這個平台的 ASN 會自己檢查、下載、安裝新版；
// 「自動檢查」與「立即檢查」都掛在它上面（lib/settings/setting-needs.mjs 的 autoCheck、check-update）。手機與網頁是 false，不出現這兩項。
// 手機由 Google Play 更新：殼傳 PLAY_ITEMS（畫「到 Play 商店更新」或說明句），判斷與文字在 lib/update/play-update.mjs。
// 這兩個元件只負責畫與發事件：不碰 Tauri、不存任何東西。勾選用 toggle（on）、檢查用 check、開 Play 商店用 open-play、版本記錄讀失敗的「重試」用 retry。
// 版面照殼的 data-layout（shells/platform-attrs.mjs）：split＝電腦（一張設定卡＋狀態）、stack＝手機（卡片）。樣式在 ui/parts/update-panel.css。
import { AsnToggle } from './setting-parts.mjs'
import { AsnButton } from '../lib/core/ui-kit.mjs'
import { PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO, playNewText } from '../lib/update/play-update.mjs'
import { RETRY_LABEL } from '../lib/update/releases.mjs'
import { useLayout } from './layout.mjs'

export const UPDATE_LAYOUTS = Object.freeze(['split', 'stack'])

// 手機（Google Play 更新）的項目
export const PLAY_ITEMS = Object.freeze([Object.freeze({ kind: 'play', key: 'play', token: 'play' })])

// 這張能力表下有哪些自我更新項目（順序：自動檢查、立即檢查）。token＝設定值清單與 setting-needs 裡的標記，測試用它比對 needs。
export function updateItems(caps) {
  if (caps?.shellSelfUpdate !== true) return []
  return [
    { kind: 'toggle', key: 'autoCheck', token: 'autoCheck' },
    { kind: 'check', key: 'check', token: 'check-update' },
  ]
}

export const AsnUpdatePanel = {
  name: 'AsnUpdatePanel',
  components: { AsnButton, AsnToggle },
  props: {
    items: { type: Array, default: () => [] },                                // updateItems(caps) 或 PLAY_ITEMS；空的整塊不顯示
    layout: { type: String, default: 'split' },                               // split＝電腦、stack＝手機（填別的值一律當 split）
    autoCheck: { type: Boolean, default: false },                             // 「自動檢查」的現值（電腦）
    checking: { type: Boolean, default: false },                              // 正在檢查（按鈕變灰）
    busy: { type: Boolean, default: false },                                  // 正在安裝（按鈕變灰）
    status: { type: Object, default: () => ({ tone: '', head: '', lines: [] }) },   // 電腦的狀態：{ tone, head, lines }
    play:{ type: Object, default: () => ({ kind: 'unknown' }) },             // Play 版的畫面狀態（playUpdateView 的結果）：new／latest／unknown
  },
  emits: ['toggle', 'check', 'open-play'],
  setup(props) {
    const { computed } = globalThis.Vue
    const { stack, lay } = useLayout(props)
    const has = kind => props.items.some(i => i.kind === kind)
    const playText = computed(() => (props.play.kind === 'new' ? playNewText(props.play.version) : ''))
    return { stack, lay, has, playText, PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO }
  },
  template: `<template v-if="!stack">
    <section v-if="has('toggle') || has('check')" class="set-card asn-update-card" :class="lay" aria-label="更新">
      <asn-toggle v-if="has('toggle')" :model-value="autoCheck === true" label="自動檢查更新" @change="on => $emit('toggle', on)"></asn-toggle>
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
      <template v-if="has('play') && play.kind === 'new'">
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
    return { ...useLayout(props), RETRY_LABEL }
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
