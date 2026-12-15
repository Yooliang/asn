import { USAGE_TEXT } from './usage-model.mjs'
import { AsnHoverTip, AsnHelp } from '../core/ui-kit.mjs'
import { usePaneTell } from '../chat/chatpane/pane-bar.mjs'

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
const explainBlocked = (item, tell) => { if (!item?.disabled) return false; if (item.hint) tell('usage_hint_ok', { text: item.hint.text }); return true }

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
    const { tell } = usePaneTell()
    const dismissed = ref(false)
    function onSince() { const b = props.view.since?.btn; if (b && !explainBlocked(b, tell)) emit('since') }
    function onRecalc() {
      const r = props.view.recalc
      if (!r || explainBlocked(r, tell)) return
      emit('recalc')
    }
    function onEsc(ev) { const root = ev.currentTarget; root.querySelector(':focus')?.blur?.(); root.blur?.(); dismissed.value = true }
    const onTap = () => { if (props.phone) emit('open') }
    const uid = `hover-tip-${++tipSeq}`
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
  components: { UsageIcon, AsnHelp },
  props: { view: { type: Object, required: true } },
  emits: ['since'],
  setup(props, { emit }) {
    const onSince = () => { const b = props.view.since?.btn; if (b && !b.disabled) emit('since') }
    return { onSince, vendorIcon, USAGE_TEXT }
  },
  template: `<div class="usage-sheet">
    <div class="usage-sheet-top">
      <span class="usage-sheet-grip" aria-hidden="true"></span>
      <p class="usage-sheet-acct" v-if="view.account"><usage-icon :name="vendorIcon(view.account)"></usage-icon><span class="usage-mail">{{ view.account.email }}</span><span class="usage-sheet-dev" v-if="view.device">{{ view.device }}</span></p>
    </div>
    <div class="usage-sheet-scroll">
      <p class="usage-sheet-none" v-if="view.mode === 'none'"><usage-icon name="info"></usage-icon>{{ view.none }}</p>
      <template v-else>
        <section class="usage-sec" v-if="view.ctxDetail">
          <h2 class="usage-sheet-h"><usage-icon name="gauge"></usage-icon>{{ USAGE_TEXT.ctxTitle }}<asn-help :label="'說明：' + USAGE_TEXT.ctxTitle" :text="view.ctxDetail.tip.join(' ')"></asn-help></h2>
          <div class="usage-gaugerow"><div class="usage-gauge" :class="view.ctxDetail.pct === null ? 'is-pending' : 'tone-' + view.ctxDetail.tone" role="meter" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="view.ctxDetail.pct" :aria-label="USAGE_TEXT.ctxTitle"><i v-if="view.ctxDetail.pct !== null" :style="{ width: view.ctxDetail.pct + '%' }"></i></div><b class="usage-gauge-pct" :class="view.ctxDetail.tone ? 'tone-' + view.ctxDetail.tone : ''">{{ view.ctxDetail.pct === null ? '—' : view.ctxDetail.pct + '%' }}</b></div>
          <p class="usage-sheet-line">{{ view.ctxDetail.line }}</p>
        </section>
        <section class="usage-sec" v-if="view.compactDetail">
          <h2 class="usage-sheet-h"><usage-icon name="compress"></usage-icon>{{ USAGE_TEXT.compactTitle }}<asn-help :label="'說明：' + USAGE_TEXT.compactTitle" :text="view.compactDetail.tip.join(' ')"></asn-help><span class="usage-sheet-hv">{{ view.compactDetail.n === null ? '—' : view.compactDetail.n + ' 次' }}</span></h2>
          <p class="usage-sheet-line"><span v-if="view.compactDetail.hot" class="usage-sheet-hot">{{ view.compactDetail.line }}</span><template v-else>{{ view.compactDetail.line }}</template></p>
        </section>
        <section class="usage-sec" v-if="view.tokens || view.calc !== 'idle'">
          <h2 class="usage-sheet-h"><usage-icon name="coin"></usage-icon>{{ USAGE_TEXT.tokenTitle }}<asn-help v-if="view.tokens" :label="'說明：' + USAGE_TEXT.tokenTitle" :text="view.tokens.tipLines.join(' ')"></asn-help></h2>
          <p class="usage-sheet-small" v-if="view.calc === 'running'">{{ USAGE_TEXT.recalcBusy }}</p>
          <template v-if="view.tokens">
            <div class="usage-row" v-for="r in view.tokens.rows" :key="r.key" :class="{ 'is-sub': r.sub, 'is-total': r.main }"><span class="usage-row-lab"><usage-icon v-if="r.flag" name="flag"></usage-icon>{{ r.label }}</span><b>{{ r.value }}</b></div>
            <p class="usage-sheet-foot" v-if="view.tokens.cache">{{ view.tokens.cache }}</p>
            <p class="usage-sheet-line" v-if="view.stale"><span class="usage-dot" aria-hidden="true"></span> {{ view.stale.note }}</p>
            <p class="usage-sheet-line" v-else-if="view.tokens.meta">{{ view.tokens.meta }}</p>
          </template>
          <div class="usage-sheet-since" v-if="view.since">
            <p class="usage-sheet-bad usage-sheet-since-bad" v-if="view.since.failText">{{ view.since.failText }}</p>
            <p class="usage-sheet-small usage-sheet-since-off" v-if="view.since.btn.offline">{{ view.since.btn.offlineText }}</p>
            <button type="button" class="usage-sheet-since-btn" :class="{ 'is-stale': view.since.btn.confirming, 'is-busy': view.since.btn.busy, 'is-blocked': view.since.btn.offline }" :aria-disabled="view.since.btn.disabled ? 'true' : 'false'" @click.stop="onSince"><usage-icon name="flag"></usage-icon>{{ view.since.btn.label }}</button>
            <p class="usage-sheet-small usage-sheet-since-ask" v-if="view.since.btn.confirming">{{ view.since.btn.ask }}</p>
          </div>
          <p class="usage-sheet-bad" v-if="view.failText">{{ view.failText }}</p>
        </section>
      </template>
    </div>
  </div>`,
}
