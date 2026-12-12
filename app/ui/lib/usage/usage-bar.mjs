// 用量列的畫面元件（#2708、#2731）：電腦（ChatPane 最底下那一條）與手機（同一條＋抽屜）共用，只換樣式（themes 的 .usage-*）。
// 只顯示、只發事件：since（按重新起算）、recalc（按校準數字）、open（手機按條上任一處）；資料來自 usage-model.mjs 的 usageView，不碰網路。
// 兩顆鈕（名字不能只差一個字）：「重新起算」＝旗子，從現在起重新累加，起算點存後台，電腦與手機都能按；「校準數字」＝請夥伴所在的電腦重讀對話記錄、重新加總，不動起算點。
// 條上一律單列、沒有任何鈕、不寫起算日期（擁有者 12/5 晚間）；兩顆鈕都在按下去才看得到的明細裡：電腦是累積那格的明細浮層（停住會出現，按一下累積那格才釘住、裡面的鈕才按得到；點別處或按 Esc 才收），手機是抽屜。
// 按了變灰的鈕（起算中、連不上、計算中、不在這台電腦）：不發事件，用共用的結果提示（畫面規範位置 D、showResult）說原因，手機沒有停住提示、不能靜默。
// 條上只放圖示和數字，說明字放在 title、電腦的明細浮層與手機抽屜。圖示是內嵌 SVG，顏色跟著文字色（currentColor）。
import { USAGE_TEXT } from './usage-model.mjs'
import { showResult, AsnHoverTip } from '../core/ui-kit.mjs'

const ICONS = {
  gauge: '<path d="M4.5 17a7.5 7.5 0 1 1 15 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M12 17l3.6-4.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  compress: '<path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  coin: '<path d="M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zM5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  flag: '<path d="M6 21V4M6 4h11l-2.6 4L17 12H6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  claude: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  vendor: '<path d="M4 5h16v14H4zM7.5 10l3 2-3 2M12.5 15h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5M12 7.6v.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
}
export const UsageIcon = {
  name: 'UsageIcon',
  props: { name: { type: String, default: 'info' } },
  setup(props) { return { svg: () => ICONS[props.name] ?? ICONS.info } },
  template: '<svg class="usage-ic" :class="\'usage-ic-\' + name" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false" v-html="svg()"></svg>',
}
let tipSeq = 0
const vendorIcon = a => (a?.vendor === 'claude' ? 'claude' : 'vendor')
// 按了變灰的鈕要說的那一句：走結果提示，位置跟校準失敗的提示同一處（訊息區下緣、輸入區正上方，不蓋住按鈕）；回 true＝已說明，不發事件
const explainBlocked = item => { if (!item?.disabled) return false; if (item.hint) showResult(item.hint.kind, item.hint.text, { at: 'chat' }); return true }

export const UsageBar = {
  name: 'UsageBar',
  components: { UsageIcon, AsnHoverTip },
  props: {
    view: { type: Object, required: true },   // usageView() 的結果
    phone: { type: Boolean, default: false },
  },
  emits: ['since', 'recalc', 'open'],
  setup(props, { emit }) {
    const { ref } = globalThis.Vue
    const dismissed = ref(false)   // 按過 Esc、滑鼠還停在累積格上：浮層先收著；滑鼠離開或再次取得焦點才解除
    function onSince() { const b = props.view.since?.btn; if (b && !explainBlocked(b)) emit('since') }
    function onRecalc() {
      const r = props.view.recalc
      if (!r || explainBlocked(r)) return
      emit('recalc')
    }
    // 明細浮層靠累積那格的焦點留著（:focus-within），滑鼠停住（:hover）也會開；按 Esc 要真的收起來：放掉焦點，並加 is-dismissed 壓過 :hover（滑鼠移進來、離開、再次取得焦點都解除：點一下釘住、滑鼠移開再按 Esc 的情形，下次移上去就要出現）
    function onEsc(ev) { const root = ev.currentTarget; root.querySelector(':focus')?.blur?.(); root.blur?.(); dismissed.value = true }
    const onTap = () => { if (props.phone) emit('open') }
    const uid = `hover-tip-${++tipSeq}`   // 停住提示的編號：元件用 aria-describedby 指向它，讀螢幕的人也聽得到
    return { onSince, onRecalc, onEsc, dismissed, onTap, vendorIcon, USAGE_TEXT, uid }
  },
  template: `<div class="usage-bar" :class="[phone ? 'is-phone' : 'is-desk', view.mode === 'none' ? 'is-none' : '']" :role="phone ? 'button' : 'group'" :tabindex="phone ? 0 : null" :aria-label="phone ? USAGE_TEXT.sheetTitle + '，按一下看明細' : USAGE_TEXT.sheetTitle" @click="onTap" @keydown.enter.self.prevent="onTap" @keydown.space.self.prevent="onTap">
    <span class="usage-acct" v-if="!phone && view.account" :title="view.account.email"><usage-icon :name="vendorIcon(view.account)"></usage-icon><span class="usage-mail">{{ view.account.email }}</span></span>
    <span class="usage-none" v-if="view.mode === 'none'"><usage-icon name="info"></usage-icon>{{ view.none }}</span>
    <template v-else>
      <span class="usage-item usage-compact" v-if="view.compact" :class="[{ 'is-hot': view.compact.hot }, phone ? '' : 'asn-hover-host']" :tabindex="phone ? null : 0" :title="phone ? view.compact.title : null" :aria-describedby="phone ? null : uid + '-compact'"><usage-icon name="compress"></usage-icon><b>{{ view.compact.text }}</b><asn-hover-tip v-if="!phone" :id="uid + '-compact'" :text="view.compact.title"></asn-hover-tip></span>
      <span class="usage-item usage-compact is-empty" v-else><usage-icon name="compress"></usage-icon><b class="usage-ph">—</b></span>
      <span class="usage-item usage-tokens" :title="phone ? (view.stale ? view.stale.title : view.tokens?.title || '') : null" :tabindex="!phone && view.tokens ? 0 : null" :class="{ 'is-dismissed': dismissed }" @keydown.esc="onEsc" @mouseenter="dismissed = false" @mouseleave="dismissed = false" @focusin="dismissed = false">
        <span class="usage-tok-ic"><usage-icon name="coin"></usage-icon><i class="usage-dot" v-if="view.stale" aria-hidden="true"></i></span>
        <b v-if="view.tokens">{{ view.tokens.text }}</b>
        <span class="usage-meter is-pending" v-else-if="view.calc === 'running'" aria-hidden="true"></span>
        <span class="usage-ph" v-else>—</span>
        <span class="usage-pop" v-if="!phone && view.tokens" role="dialog" :aria-label="USAGE_TEXT.tokenDialog">
          <span class="usage-pop-h"><usage-icon name="coin"></usage-icon>{{ USAGE_TEXT.tokenTitle }}</span>
          <span class="usage-row" v-for="r in view.tokens.rows" :key="r.key" :class="{ 'is-sub': r.sub, 'is-total': r.main }"><span class="usage-row-lab"><usage-icon v-if="r.flag" name="flag"></usage-icon>{{ r.label }}</span><b>{{ r.value }}</b></span>
          <span class="usage-pop-cache" v-if="view.tokens.cache">{{ view.tokens.cache }}</span>
          <span class="usage-pop-since">
            <span class="usage-pop-bad" v-if="view.since.failText">{{ view.since.failText }}</span>
            <span class="usage-pop-small" v-if="view.since.btn.offline">{{ view.since.btn.offlineText }}</span>
            <button type="button" class="usage-pop-since-btn" :class="{ 'is-stale': view.since.btn.confirming, 'is-busy': view.since.btn.busy, 'is-blocked': view.since.btn.offline }" :aria-disabled="view.since.btn.disabled ? 'true' : 'false'" @click.stop="onSince"><usage-icon name="flag"></usage-icon>{{ view.since.btn.label }}</button>
            <span class="usage-pop-small" v-if="view.since.btn.confirming">{{ view.since.btn.ask }}</span>
          </span>
          <span class="usage-pop-calib">
            <button type="button" class="asn-btn usage-calib" :class="{ 'st-busy': view.recalc.busy, 'st-blocked': view.recalc.blocked }" :aria-disabled="view.recalc.disabled ? 'true' : 'false'" @click.stop="onRecalc">{{ USAGE_TEXT.recalc }}</button>
            <span class="usage-calib-aside"><span v-for="(n, i) in view.recalc.notes" :key="i">{{ n }}</span></span>
          </span>
        </span>
      </span>
      <span class="usage-item usage-ctx" v-if="view.ctx" :class="phone ? '' : 'asn-hover-host'" :tabindex="phone ? null : 0" :title="phone ? view.ctx.title : null" :aria-describedby="phone ? null : uid + '-ctx'"><usage-icon name="gauge"></usage-icon><span class="usage-meter" :class="'tone-' + view.ctx.tone" role="meter" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="view.ctx.pct" :aria-label="view.ctx.title"><i :class="'tone-' + view.ctx.tone" :style="{ width: view.ctx.pct + '%' }"></i></span><b>{{ view.ctx.text }}</b><asn-hover-tip v-if="!phone" :id="uid + '-ctx'" :text="view.ctx.title" align="end"></asn-hover-tip></span>
      <span class="usage-item usage-ctx is-empty" v-else><usage-icon name="gauge"></usage-icon><span class="usage-meter is-pending" aria-hidden="true"></span><b class="usage-ph">—</b></span>
    </template>
  </div>`,
}

// 手機的抽屜內容：最上面帳號信箱，接著累積 token 明細，然後整寬的「重新起算」（確認時變琥珀色、下面一行說明），最底小一點的「校準數字」（旁邊寫資料多舊、不在這台的原因）。外面那層浮層（m-ops）在 m.html
// 手機沒有停住提示（按一下條就開抽屜），設計稿畫在條上的說明改放抽屜：到了自動交接那一輪的「已壓縮 N 次，請交接」（字與電腦停住提示同一句，來自 view.compact.title，不另寫字串）、重新起算失敗與連不上各一行（鈕上方）
export const UsageSheet = {
  name: 'UsageSheet',
  components: { UsageIcon },
  props: { view: { type: Object, required: true } },
  emits: ['since'],
  setup(props, { emit }) {
    const { ref } = globalThis.Vue
    const openTip = ref('')
    const toggleTip = id => { openTip.value = openTip.value === id ? '' : id }
    const onSince = () => { const b = props.view.since?.btn; if (b && !b.disabled) emit('since') }
    return { onSince, vendorIcon, USAGE_TEXT, openTip, toggleTip }
  },
  template: `<div class="usage-sheet" @click="openTip = ''">
    <div class="usage-sheet-top">
      <span class="usage-sheet-grip" aria-hidden="true"></span>
      <p class="usage-sheet-acct" v-if="view.account"><usage-icon :name="vendorIcon(view.account)"></usage-icon><span class="usage-mail">{{ view.account.email }}</span><span class="usage-sheet-dev" v-if="view.device">{{ view.device }}</span></p>
    </div>
    <div class="usage-sheet-scroll">
      <p class="usage-sheet-none" v-if="view.mode === 'none'"><usage-icon name="info"></usage-icon>{{ view.none }}</p>
      <template v-else>
        <section class="usage-sec" v-if="view.ctxDetail">
          <h2 class="usage-sheet-h"><usage-icon name="gauge"></usage-icon>{{ USAGE_TEXT.ctxTitle }}<button type="button" class="usage-q" :aria-expanded="openTip === 'ctx' ? 'true' : 'false'" :aria-label="'說明：' + USAGE_TEXT.ctxTitle" @click.stop="toggleTip('ctx')">？</button></h2>
          <div class="usage-gaugerow"><div class="usage-gauge" :class="view.ctxDetail.pct === null ? 'is-pending' : 'tone-' + view.ctxDetail.tone" role="meter" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="view.ctxDetail.pct" :aria-label="USAGE_TEXT.ctxTitle"><i v-if="view.ctxDetail.pct !== null" :style="{ width: view.ctxDetail.pct + '%' }"></i></div><b class="usage-gauge-pct" :class="view.ctxDetail.tone ? 'tone-' + view.ctxDetail.tone : ''">{{ view.ctxDetail.pct === null ? '—' : view.ctxDetail.pct + '%' }}</b></div>
          <p class="usage-sheet-line">{{ view.ctxDetail.line }}</p>
          <div class="usage-tip" :class="{ 'is-open': openTip === 'ctx' }" role="tooltip"><p v-for="(t, i) in view.ctxDetail.tip" :key="i">{{ t }}</p></div>
        </section>
        <section class="usage-sec" v-if="view.compactDetail">
          <h2 class="usage-sheet-h"><usage-icon name="compress"></usage-icon>{{ USAGE_TEXT.compactTitle }}<button type="button" class="usage-q" :aria-expanded="openTip === 'compact' ? 'true' : 'false'" :aria-label="'說明：' + USAGE_TEXT.compactTitle" @click.stop="toggleTip('compact')">？</button><span class="usage-sheet-hv">{{ view.compactDetail.n === null ? '—' : view.compactDetail.n + ' 次' }}</span></h2>
          <p class="usage-sheet-line"><span v-if="view.compactDetail.hot" class="usage-sheet-hot">{{ view.compactDetail.line }}</span><template v-else>{{ view.compactDetail.line }}</template></p>
          <div class="usage-tip" :class="{ 'is-open': openTip === 'compact' }" role="tooltip"><p v-for="(t, i) in view.compactDetail.tip" :key="i">{{ t }}</p></div>
        </section>
        <section class="usage-sec">
          <h2 class="usage-sheet-h"><usage-icon name="coin"></usage-icon>{{ USAGE_TEXT.tokenTitle }}<button type="button" class="usage-q" v-if="view.tokens" :aria-expanded="openTip === 'tokens' ? 'true' : 'false'" :aria-label="'說明：' + USAGE_TEXT.tokenTitle" @click.stop="toggleTip('tokens')">？</button></h2>
          <p class="usage-sheet-small" v-if="view.calc === 'running'">{{ USAGE_TEXT.recalcBusy }}</p>
          <template v-if="view.tokens">
            <div class="usage-row" v-for="r in view.tokens.rows" :key="r.key" :class="{ 'is-sub': r.sub, 'is-total': r.main }"><span class="usage-row-lab"><usage-icon v-if="r.flag" name="flag"></usage-icon>{{ r.label }}</span><b>{{ r.value }}</b></div>
            <p class="usage-sheet-foot" v-if="view.tokens.cache">{{ view.tokens.cache }}</p>
            <p class="usage-sheet-line" v-if="view.stale"><span class="usage-dot" aria-hidden="true"></span> {{ view.stale.note }}</p>
            <p class="usage-sheet-line" v-else-if="view.tokens.meta">{{ view.tokens.meta }}</p>
          </template>
          <div class="usage-tip is-up" v-if="view.tokens" :class="{ 'is-open': openTip === 'tokens' }" role="tooltip"><p v-for="(t, i) in view.tokens.tipLines" :key="i">{{ t }}</p></div>
          <p class="usage-sheet-bad usage-sheet-since-bad" v-if="view.since.failText">{{ view.since.failText }}</p>
          <p class="usage-sheet-small usage-sheet-since-off" v-if="view.since.btn.offline">{{ view.since.btn.offlineText }}</p>
          <button type="button" class="usage-sheet-since-btn" :class="{ 'is-stale': view.since.btn.confirming, 'is-busy': view.since.btn.busy, 'is-blocked': view.since.btn.offline }" :aria-disabled="view.since.btn.disabled ? 'true' : 'false'" @click.stop="onSince"><usage-icon name="flag"></usage-icon>{{ view.since.btn.label }}</button>
          <p class="usage-sheet-small usage-sheet-since-ask" v-if="view.since.btn.confirming">{{ view.since.btn.ask }}</p>
          <p class="usage-sheet-bad" v-if="view.failText">{{ view.failText }}</p>
        </section>
      </template>
    </div>
  </div>`,
}
