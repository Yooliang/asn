// 「帳號清單」共用元件 AsnAccountList（#1763 C8a，規格 U11）：電腦設定頁的帳號頁（lib/settings/settings-panel.mjs）與手機的帳號頁（pages/m/m.html）用這一份畫「按廠牌分區的帳號清單」。
// 只負責畫與發事件：不碰 Tauri、不存任何東西、不引入平台能力表。廠牌區段（vendors）、登入失效條（notices）、額度指引（guideOf）都由殼算好傳進來：
//   電腦＝settings-panel.mjs 的 vendorSections／loginNotices／quotaGuideFor；手機＝m.js 的 acctMy.vendors／acctLoginNotices。
// 每個帳號怎麼畫由殼決定：殼在 card 插槽放自己的 <asn-account-card>（兩個殼傳給帳號卡的資料與按鈕行為本來就不同，這一張不統一它們），插槽拿到 { vendor: 廠牌區段, acct: 帳號 }。
//   預設插槽放在所有廠牌區段後面、還在整塊裡面（手機放「還沒登入 Codex 的電腦」那一列，電腦沒有）。
// 兩種版面的標籤、順序、class、屬性、字都跟搬家前逐字相同：split＝電腦（dv-*）、stack＝手機（m-dv-*）；沿用原本的 class，沒有新增或刪除 CSS。
// 根元素就是原本的 <section>（單一根，不多包一層、不加新 class），所以版面不受影響。
// 廠牌圖示取自 lib/roster/vendor-icons.mjs（電腦與手機原本就用同一支 vendorIconSvg），所以元件直接引入，不另傳。
import { vendorIconSvg } from '../lib/roster/vendor-icons.mjs'
import { useStack } from './layout.mjs'

export const ACCOUNT_LIST_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnAccountList = {
  name: 'AsnAccountList',
  props: {
    layout: { type: String, default: 'split' },                                // split＝電腦、stack＝手機（填別的值一律當 split）
    vendors: { type: Array, default: () => [] },                               // 廠牌區段：每筆 { key, label, accounts[] }（電腦＝vendorSections 的結果、手機＝acctMy.vendors）
    title: { type: String, default: '' },                                      // 整塊的名字（給讀屏用，不畫在畫面上）
    empty: { type: String, default: '' },                                      // 一個帳號都沒有時的說明；沒有就不畫
    notices: { type: Array, default: () => [] },                               // 登入失效條的項目 [{ key, text }]；空陣列不畫
    guideOf: { type: Function, default: () => '' },                            // 廠牌 key → 額度指引字串；只有電腦傳，沒有字就不畫那一塊
  },
  setup(props) {
    return { stack: useStack(props), vendorIconSvg }
  },
  template: `<section v-if="!stack" class="dv-my" :aria-label="title">
      <small v-if="empty">{{ empty }}</small>
      <ul class="dv-lostnotes" role="status" v-if="notices.length"><li v-for="n in notices" :key="n.key">{{ n.text }}</li></ul>
      <div class="dv-my-v" v-for="v in vendors" :key="v.key" :data-vendor="v.key">
        <header class="dv-vh"><span class="dv-vicon" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b></header>
        <div class="dv-vq" v-if="guideOf(v.key)"><small class="dv-guide">{{ guideOf(v.key) }}</small></div>
        <ul class="dv-accts">
          <slot name="card" v-for="a in v.accounts" :key="a.account" :vendor="v" :acct="a"></slot>
        </ul>
      </div>
      <slot></slot>
    </section>
    <section v-else class="m-dv-my" role="region" :aria-label="title">
      <p class="m-fine" v-if="empty">{{ empty }}</p>
      <ul class="m-dv-lostnotes" role="status" v-if="notices.length"><li v-for="n in notices" :key="n.key">{{ n.text }}</li></ul>
      <div class="m-dv-my-v" v-for="v in vendors" :key="v.key" :data-vendor="v.key">
        <header class="m-dv-vh"><span class="m-dv-vi" aria-hidden="true" v-html="vendorIconSvg(v.key)"></span><b>{{ v.label }}</b></header>
        <div class="dv-vq" v-if="guideOf(v.key)"><small class="dv-guide">{{ guideOf(v.key) }}</small></div>
        <ul class="m-dv-accts">
          <slot name="card" v-for="a in v.accounts" :key="a.account" :vendor="v" :acct="a"></slot>
        </ul>
      </div>
      <slot></slot>
    </section>`,
}
