// 「帳號卡」共用元件 AsnAccountCard（#2698，議題 Yooliang/asn#2698）：電腦設定頁（lib/settings/settings-panel.mjs 的帳號頁）與手機帳號頁（pages/m/m.html）用同一份標記，
// 差別只有版面類別 is-split（電腦）／is-stack（手機），尺寸與外觀都在 parts/account-card.css 與三套外觀的樣式裡。
// 左右分欄：標頭（信箱、方案、⋯）→ 橫貫整張卡的分隔線 → 左欄額度圓環（兩種額度時 5 小時畫成圓環下方的橫條）、右欄設備列（一台一列，鈕靠這一列右端）。
// 只負責畫與發事件：不碰 Tauri、不存任何東西。資料都由殼傳進來（額度怎麼算、設備列怎麼排、誰能切換，照原本的共用函式）：
//   電腦＝settings-panel.mjs 的 devRows／pressDev／rowResult；手機＝use-account-switch.mjs 的 acctDevRows／acctDevPress／acctRowResult。
// 各鈕的行為不改，只是搬位置：按「切換」送 switch、按「重新登入」送 relogin（都帶那一列），殼接到原本的處理函式。
// 沒有進行中的動作時才能按；使用中、離線中、不能切換的鈕是不能按的狀態（AsnButton 的 state）。
// 電腦獨有的東西用插槽放回原位：menu（標頭右端的「⋯」選單，查詢代碼只有電腦有）、dev-extra（設備列下方展開的重新登入確認與進度）、foot（查詢代碼的確認、結果與代碼）。
import { AsnButton } from '../lib/core/ui-kit.mjs'
import { LOGIN_LOST_TEXT, SUB_LAPSED_TEXT, DEVICE_BUTTON_TEXT, DEVICE_ROW_TEXT, CLOUD_SLOT_TEXT, CLOUD_PAIR_VENDORS, cloudTitleOf } from '../lib/account/account-roster.mjs'
import { PLAN_UNKNOWN, planLabel } from '../lib/account/account-quota.mjs'
import { RING_TEXT, quotaRingView } from '../lib/account/quota-ring.mjs'
import { accountCardKey, accountStatusOf } from '../lib/device/device-account-lines.mjs'
import { useLayout } from './layout.mjs'

export const HOLD_MS = 500    // 滑鼠停住／手指長按多久才顯示「額度回報時間」（滑過去、點一下都不顯示）
export const SHOW_MS = 2500   // 手指長按顯示後多久自己收起（放開手指之後不用再點一次）

// 圓環的幾何：viewBox 100×100、圓心 50、半徑 44（線寬 9 由樣式決定）；弧長＝圓周 × 剩餘百分比，從正上方順時針畫
const RING_R = 44
const RING_C = 2 * Math.PI * RING_R
const arcOf = pct => { const len = (RING_C * pct) / 100; return `${len.toFixed(2)} ${(RING_C - len).toFixed(2)}` }

export const AsnAccountCard = {
  name: 'AsnAccountCard',
  components: { AsnButton },
  props: {
    vendor: { type: String, required: true },
    acct: { type: Object, required: true },                                      // 一個帳號（rosterView 的一列：account、plan、quota、subLapsed…）
    rows: { type: Array, default: () => [] },                                    // 這個帳號的設備列（accountDeviceRows 的結果；某台額度讀不到時那一列帶 quotaNote，畫在名稱與鈕那一行的下面）
    loginLost: { type: Boolean, default: false },                                // 有哪一台登入失效（accountLoginLost）
    busy: { type: Boolean, default: false },                                     // 有動作進行中：「切換」「重新登入」都不能按
    layout: { type: String, default: 'split' },                                  // split＝電腦、stack＝手機（填別的值一律當 split）
    resultOf: { type: Function, default: () => null },                           // node → { phase: 'waiting'｜'ok'｜'fail', text }｜null（切換的結果，寫在那一列下方）
    reloginLabel: { type: String, default: '' },
    reloginDisabled: { type: Function, default: () => false },                   // 設備列 → 這一列的「重新登入」現在不能按（電腦：那台正在重新登入）
    cloud: { type: Object, default: null },
    pairable: { type: Boolean, default: false },
    footAnchor: { type: Boolean, default: false },
  },
  emits: ['switch', 'relogin', 'pair', 'partners'],
  setup(props) {
    const { computed, ref, onBeforeUnmount } = globalThis.Vue
    const { lay } = useLayout(props)
    const quota = computed(() => props.acct.quota ?? {})
    const view = computed(() => quotaRingView(quota.value, { loginLost: props.loginLost, subLapsed: props.acct.subLapsed === true }))
    const status = computed(() => accountStatusOf({ loginLost: props.loginLost, subLapsed: props.acct.subLapsed === true, exhausted: quota.value.exhausted === true }))
    const plan = computed(() => planLabel(props.acct.plan) || PLAN_UNKNOWN)
    const cardKey = computed(() => accountCardKey(props.vendor, props.acct.account))
    const ring = computed(() => (view.value.kind === 'ring' ? view.value.ring : null))
    const ringClass = computed(() => ['asn-ring', ring.value ? `lv-${ring.value.level}` : 'is-blank'])
    const arc = computed(() => (ring.value && ring.value.pct > 0 ? arcOf(ring.value.pct) : ''))
    const heading = computed(() => (ring.value ? ring.value.label : view.value.title))
    const subline = computed(() => (ring.value ? ring.value.reset : view.value.sub))
    // 「N 天前」只放在負責回報額度的那幾台旁；沒有時間就不畫標籤
    const ageOf = b => (quota.value.ageLabel && (quota.value.readNodes || []).includes(b.node) ? quota.value.ageLabel : '')
    const whyId = b => `asn-acct-why-${props.vendor}-${props.acct.account}-${b.node}`
    // 停住（滑鼠）／長按（手指）「N 天前」顯示「額度回報時間」；鍵盤聚焦也顯示。同一時間只顯示一個
    const tipNode = ref('')
    let holdTimer = 0, hideTimer = 0
    const clearTimers = () => { clearTimeout(holdTimer); clearTimeout(hideTimer); holdTimer = 0; hideTimer = 0 }
    const showTip = node => { clearTimeout(hideTimer); tipNode.value = node }
    const hideTip = () => { clearTimers(); tipNode.value = '' }
    const holdThen = (node, after) => { clearTimeout(holdTimer); holdTimer = setTimeout(() => { holdTimer = 0; showTip(node); after?.() }, HOLD_MS) }
    // 指標類型沒帶（舊環境）時，進入／離開當滑鼠、按下當手指
    const hoverIn = (node, ev) => { if (ev?.pointerType === 'mouse' || ev?.pointerType === undefined) holdThen(node) }
    const hoverOut = ev => { if (ev?.pointerType === 'mouse' || ev?.pointerType === undefined) hideTip() }
    const pressDown = (node, ev) => { if (ev?.pointerType !== 'mouse') holdThen(node, () => { hideTimer = setTimeout(hideTip, SHOW_MS) }) }
    const pressUp = () => { clearTimeout(holdTimer); holdTimer = 0 }   // 放開只取消「還沒到的長按」，已顯示的留著到時間自己收
    onBeforeUnmount(clearTimers)
    const pairableVendor = computed(() => CLOUD_PAIR_VENDORS.includes(props.vendor))
    const hasCloud = computed(() => Boolean(props.cloud) || pairableVendor.value)
    const cloudTitle = computed(() => cloudTitleOf(props.vendor))
    return { hasCloud, pairableVendor, cloudTitle, lay, view, status, plan, cardKey, ring, ringClass, arc, heading, subline, ageOf, whyId, tipNode, showTip, hideTip, hoverIn, hoverOut, pressDown, pressUp, CLOUD_SLOT_TEXT, LOGIN_LOST_TEXT, SUB_LAPSED_TEXT, DEVICE_BUTTON_TEXT, DEVICE_ROW_TEXT, RING_TEXT, RING_R }
  },
  template: `<li :class="['asn-acct', lay]" :data-acct-card="cardKey" :data-status="status">
    <header class="asn-acct-head">
      <span class="asn-acct-mail" :title="acct.account">{{ acct.account }}</span>
      <span class="asn-acct-tags">
        <span class="asn-tag-fail" v-if="acct.subLapsed">{{ SUB_LAPSED_TEXT.tag }}</span>
        <span class="asn-acct-plan" v-else>{{ plan }}</span>
        <span class="asn-acct-lost" v-if="loginLost">{{ LOGIN_LOST_TEXT.tag }}</span>
        <slot name="menu"></slot>
      </span>
    </header>
    <div class="asn-acct-body">
      <div :class="['asn-acct-quota', { 'is-stale': view.stale }]">
        <div :class="ringClass" role="img" :aria-label="ring ? ring.aria : view.aria">
          <svg class="asn-ring-svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><circle class="asn-ring-track" cx="50" cy="50" :r="RING_R"></circle><circle class="asn-ring-arc" v-if="arc" cx="50" cy="50" :r="RING_R" :stroke-dasharray="arc" transform="rotate(-90 50 50)"></circle></svg>
          <span class="asn-ring-num" aria-hidden="true">{{ ring ? ring.pct : RING_TEXT.blank }}<small v-if="ring">%</small></span>
        </div>
        <b class="asn-acct-qname" v-if="heading">{{ heading }}</b>
        <span class="asn-acct-qreset" v-if="subline">{{ subline }}</span>
        <div :class="['asn-acct-five', 'lv-' + view.bar.level]" v-if="view.bar">
          <span class="asn-acct-five-top"><span>{{ view.bar.label }}</span><b>{{ view.bar.pct }}%</b></span>
          <div class="asn-acct-five-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="view.bar.pct" :aria-label="view.bar.aria"><span class="asn-acct-five-fill" :style="{ width: view.bar.pct + '%' }"></span></div>
          <span class="asn-acct-qreset" v-if="view.bar.reset">{{ view.bar.reset }}</span>
        </div>
        <small class="asn-acct-fivegone" v-if="view.note">{{ view.note }}</small>
      </div>
      <div class="asn-acct-devs" v-if="rows.length || hasCloud" :data-toast-anchor="footAnchor ? 'foot' : null" role="group" :aria-label="DEVICE_BUTTON_TEXT.group + ' ' + acct.account">
        <div v-if="hasCloud" :class="['asn-acct-cloud', cloud ? (cloud.online ? 'is-on' : 'is-off') : 'is-empty']" :data-cloud="cloud ? cloud.node : ''">
          <span class="asn-acct-devname">
            <span class="asn-acct-devn" v-if="cloud"><span class="asn-acct-devlabel asn-acct-cloudname" :title="cloud.label">{{ cloud.label }}</span><i class="asn-acct-clouddot" role="img" :title="cloud.text" :aria-label="cloud.text"></i></span>
            <span class="asn-acct-devn" v-else><span class="asn-acct-devlabel asn-acct-cloudtitle" :title="cloudTitle">{{ cloudTitle }}</span><span class="asn-acct-cloudstate">{{ CLOUD_SLOT_TEXT.empty }}</span></span>
          </span>
          <asn-button fixed class="asn-acct-cloudpair" v-if="pairable && pairableVendor" :disabled="busy" :aria-label="(cloud ? CLOUD_SLOT_TEXT.pairAgain : CLOUD_SLOT_TEXT.pair) + ' ' + acct.account" @click="$emit('pair', { vendor, account: acct.account })">{{ cloud ? CLOUD_SLOT_TEXT.pairAgain : CLOUD_SLOT_TEXT.pair }}</asn-button>
          <asn-button fixed class="asn-acct-cloudpartners" v-if="cloud && pairable" :disabled="busy" :aria-label="CLOUD_SLOT_TEXT.partners + ' ' + cloud.label" @click="$emit('partners', { node: cloud.node, label: cloud.label })">{{ CLOUD_SLOT_TEXT.partners }}</asn-button>
        </div>
        <div :class="['asn-acct-devrow', { lost: b.state === 'relogin' || b.state === 'expired' }]" v-for="b in rows" :key="b.node">
          <div class="asn-acct-dev">
            <span class="asn-acct-devname">
              <span class="asn-acct-devn"><span class="asn-acct-devlabel">{{ b.label }}</span><template v-if="ageOf(b)"><span class="asn-acct-age" tabindex="0" :aria-label="DEVICE_ROW_TEXT.readTip + '：' + ageOf(b)" @focus="showTip(b.node)" @blur="hideTip" @pointerenter="hoverIn(b.node, $event)" @pointerleave="hoverOut($event)" @pointerdown="pressDown(b.node, $event)" @pointerup="pressUp" @pointercancel="pressUp" @contextmenu.prevent>{{ ageOf(b) }}</span><span class="asn-acct-bubble" role="tooltip" v-if="tipNode === b.node">{{ DEVICE_ROW_TEXT.readTip }}</span></template></span>
              <small class="asn-acct-reason" v-if="b.reason" :id="whyId(b)">{{ b.reason }}</small>
            </span>
            <asn-button fixed class="dv-devbtn" v-if="b.state !== 'expired' && b.state !== 'relogin'" :state="b.look === 'switch' ? '' : b.look" :disabled="b.state !== 'switch' || busy" :aria-describedby="b.reason ? whyId(b) : null" @click="$emit('switch', b)">{{ DEVICE_ROW_TEXT[b.state] }}</asn-button>
            <asn-button fixed class="dv-devbtn dv-relogin-btn" :state="b.state" v-else-if="b.state === 'relogin'" :disabled="busy || reloginDisabled(b)" @click="$emit('relogin', b)">{{ reloginLabel || LOGIN_LOST_TEXT.button }}</asn-button>
          </div>
          <small class="asn-acct-quotafail" v-if="b.quotaNote">{{ b.quotaNote }}</small>
          <slot name="dev-extra" :b="b"></slot>
          <span :class="['dv-devres', resultOf(b.node).phase]" role="status" v-if="resultOf(b.node)">{{ resultOf(b.node).text }}</span>
          <asn-button fixed class="dv-devcancel" v-if="resultOf(b.node)?.cancel" :aria-label="resultOf(b.node).cancel.aria" @click="resultOf(b.node).cancel.run()">{{ resultOf(b.node).cancel.label }}</asn-button>
        </div>
      </div>
    </div>
    <slot name="foot"></slot>
  </li>`,
}
