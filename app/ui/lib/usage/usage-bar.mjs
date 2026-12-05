// 用量列的畫面元件（#2708）：電腦（ChatPane 最底下那一條）與手機（同一條＋抽屜）共用，只換樣式（themes 的 .usage-*）。
// 只顯示、只發事件：recalc（按重新計算）、open（手機按條上任一處）；資料來自 usage-model.mjs 的 usageView，不碰網路。
// 條上只放圖示和數字，說明字放在 title、電腦的明細浮層與手機抽屜。圖示是內嵌 SVG，顏色跟著文字色（currentColor）。
import { USAGE_TEXT } from './usage-model.mjs'

const ICONS = {
  gauge: '<path d="M4.5 17a7.5 7.5 0 1 1 15 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 17l3.6-4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  compress: '<path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  coin: '<path d="M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  claude: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  vendor: '<path d="M4 5h16v14H4zM7.5 10l3 2-3 2M12.5 15h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5M12 7.6v.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
}
export const UsageIcon = {
  name: 'UsageIcon',
  props: { name: { type: String, default: 'info' } },
  setup(props) { return { svg: () => ICONS[props.name] ?? ICONS.info } },
  template: '<svg class="usage-ic" :class="\'usage-ic-\' + name" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false" v-html="svg()"></svg>',
}
let tipSeq = 0
const vendorIcon = a => (a?.vendor === 'claude' ? 'claude' : 'vendor')

export const UsageBar = {
  name: 'UsageBar',
  components: { UsageIcon },
  props: {
    view: { type: Object, required: true },   // usageView() 的結果
    phone: { type: Boolean, default: false },
  },
  emits: ['recalc', 'open'],
  setup(props, { emit }) {
    const { ref, onBeforeUnmount } = globalThis.Vue
    const hint = ref('')   // 按了變灰的重新計算：就地講原因（手機沒有停住提示，不能靜默）
    let timer = null
    onBeforeUnmount(() => { if (timer) clearTimeout(timer) })
    function onRecalc() {
      const r = props.view.recalc
      if (!r) return
      if (r.disabled) { hint.value = r.title; if (timer) clearTimeout(timer); timer = setTimeout(() => { hint.value = '' }, 5000); return }
      emit('recalc')
    }
    const onTap = () => { if (props.phone) emit('open') }
    const uid = `usage-tip-${++tipSeq}`   // 停住提示的編號：元件用 aria-describedby 指向它，讀螢幕的人也聽得到
    return { onRecalc, onTap, hint, vendorIcon, USAGE_TEXT, uid }
  },
  template: `<div class="usage-bar" :class="[phone ? 'is-phone' : 'is-desk', view.mode === 'none' ? 'is-none' : '', view.failText ? 'has-fail' : '']" :role="phone ? 'button' : 'group'" :tabindex="phone ? 0 : null" :aria-label="phone ? USAGE_TEXT.sheetTitle + '，按一下看明細' : USAGE_TEXT.sheetTitle" @click="onTap" @keydown.enter.self.prevent="onTap" @keydown.space.self.prevent="onTap">
    <span class="usage-acct" v-if="!phone && view.account && !view.failText" :title="view.account.email"><usage-icon :name="vendorIcon(view.account)"></usage-icon><span class="usage-mail">{{ view.account.email }}</span></span>
    <span class="usage-bad usage-bad-desk" v-if="!phone && view.failText" :title="view.failText">{{ view.failText }}</span>
    <span class="usage-grow" aria-hidden="true"></span>
    <span class="usage-none" v-if="view.mode === 'none'"><usage-icon name="info"></usage-icon>{{ view.none }}</span>
    <template v-else>
      <span class="usage-item usage-ctx" v-if="view.ctx" :title="phone ? view.ctx.title : null" :aria-describedby="phone ? null : uid + '-ctx'"><usage-icon name="gauge"></usage-icon><span class="usage-meter" role="meter" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="view.ctx.pct" :aria-label="view.ctx.title"><i :class="'tone-' + view.ctx.tone" :style="{ width: view.ctx.pct + '%' }"></i></span><b>{{ view.ctx.text }}</b><span class="usage-tip" :id="uid + '-ctx'" role="tooltip" v-if="!phone">{{ view.ctx.title }}</span></span>
      <span class="usage-item usage-ctx is-empty" v-else><usage-icon name="gauge"></usage-icon><span class="usage-meter is-pending" aria-hidden="true"></span><b class="usage-ph">—</b></span>
      <span class="usage-item usage-compact" v-if="view.compact" :class="{ 'is-hot': view.compact.hot }" :title="phone ? view.compact.title : null" :aria-describedby="phone ? null : uid + '-compact'"><usage-icon name="compress"></usage-icon><b>{{ view.compact.text }}</b><span class="usage-tip" :id="uid + '-compact'" role="tooltip" v-if="!phone">{{ view.compact.title }}</span></span>
      <span class="usage-item usage-compact is-empty" v-else><usage-icon name="compress"></usage-icon><b class="usage-ph">—</b></span>
      <span class="usage-item usage-tokens" :title="phone ? (view.tokens?.title || '') : null" :tabindex="!phone && view.tokens ? 0 : null">
        <usage-icon name="coin"></usage-icon>
        <b v-if="view.tokens && !view.failText">{{ view.tokens.text }}</b>
        <span class="usage-meter is-pending" v-else-if="view.calc === 'running'" aria-hidden="true"></span>
        <span class="usage-ph" v-else>—</span>
        <span class="usage-pop" v-if="!phone && view.tokens && !view.failText" role="tooltip">
          <span class="usage-pop-h"><usage-icon name="coin"></usage-icon>{{ USAGE_TEXT.tokenTitle }}</span>
          <span class="usage-row" v-for="r in view.tokens.rows" :key="r.key" :class="{ 'is-sub': r.sub }"><span>{{ r.label }}</span><b>{{ r.value }}</b></span>
          <span class="usage-pop-cache" v-if="view.tokens.cache">{{ view.tokens.cache }}</span>
          <span class="usage-pop-cache usage-kept-old" v-if="view.tokens.keptOld">{{ view.tokens.keptOld }}</span>
        </span>
      </span>
      <button type="button" class="usage-recalc" :class="{ 'is-stale': view.recalc.stale, 'is-busy': view.recalc.busy, 'is-blocked': view.recalc.blocked }" :aria-disabled="view.recalc.disabled ? 'true' : 'false'" :aria-label="USAGE_TEXT.recalc" :title="phone ? view.recalc.title : null" :aria-describedby="phone ? null : uid + '-recalc'" @click.stop="onRecalc"><usage-icon name="refresh"></usage-icon><i class="usage-dot" v-if="view.recalc.stale" aria-hidden="true"></i><span class="usage-tip is-end" :id="uid + '-recalc'" role="tooltip" v-if="!phone">{{ view.recalc.title }}</span></button>
      <span class="usage-bubble" v-if="hint">{{ hint }}</span>
      <span class="usage-bad usage-bad-phone" v-if="phone && view.failText" :title="view.failText">{{ view.failText }}</span>
    </template>
  </div>`,
}

// 手機的抽屜內容：最上面帳號信箱，接著累積 token 明細，最底全寬「重新計算」。外面那層浮層（m-ops）在 m.html
export const UsageSheet = {
  name: 'UsageSheet',
  components: { UsageIcon },
  props: { view: { type: Object, required: true } },
  emits: ['recalc'],
  setup(props, { emit }) {
    const onRecalc = () => { const r = props.view.recalc; if (r && !r.disabled) emit('recalc') }
    return { onRecalc, vendorIcon, USAGE_TEXT }
  },
  template: `<div class="usage-sheet">
    <p class="usage-sheet-acct" v-if="view.account"><usage-icon :name="vendorIcon(view.account)"></usage-icon><span class="usage-mail">{{ view.account.email }}</span></p>
    <p class="usage-sheet-none" v-if="view.mode === 'none'"><usage-icon name="info"></usage-icon>{{ view.none }}</p>
    <template v-else>
      <h2 class="usage-sheet-h"><usage-icon name="coin"></usage-icon>{{ USAGE_TEXT.tokenTitle }}</h2>
      <p class="usage-sheet-bad" v-if="view.failText">{{ view.failText }}</p>
      <p class="usage-sheet-small" v-else-if="view.calc === 'running'">{{ USAGE_TEXT.recalcBusy }}</p>
      <template v-else-if="view.tokens">
        <div class="usage-row" v-for="r in view.tokens.rows" :key="r.key" :class="{ 'is-sub': r.sub }"><span>{{ r.label }}</span><b>{{ r.value }}</b></div>
        <p class="usage-sheet-small" v-if="view.tokens.cache">{{ view.tokens.cache }}</p>
        <p class="usage-sheet-small usage-kept-old" v-if="view.tokens.keptOld">{{ view.tokens.keptOld }}</p>
      </template>
      <p class="usage-sheet-small" v-if="view.stale">{{ view.stale.title.replace('，按一下重新計算', '') }}</p>
      <button type="button" class="usage-sheet-recalc" :class="{ 'is-stale': view.recalc.stale, 'is-busy': view.recalc.busy, 'is-blocked': view.recalc.blocked }" :aria-disabled="view.recalc.disabled ? 'true' : 'false'" @click="onRecalc"><usage-icon name="refresh"></usage-icon>{{ USAGE_TEXT.recalc }}</button>
      <p class="usage-sheet-small" v-if="view.recalc.disabled && !view.recalc.busy">{{ view.recalc.title }}</p>
    </template>
  </div>`,
}
