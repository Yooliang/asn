// 「換帳號後自動選繼續」共用元件 AsnOtherAccountAuto（#2725 的開關）：電腦與手機的「進階設定 → Claude」用這一份（#2923）。
// 這是 Claude 專屬的事，不放在「個人」頁（個人頁管的是 ASN 登入帳號；#2915），也不放在帳號頁。
// 只負責畫與發事件；讀、存與錯誤在 lib/settings/other-account-auto.mjs 的 otherAccountAutoState，由殼接上。
//   split＝電腦（set-card、label.chk）、stack＝手機（m-card、m-check）；開關與說明的字、class 照原本在個人頁時的樣子。
import { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } from '../lib/settings/other-account-auto.mjs'
import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const AsnOtherAccountAuto = {
  name: 'AsnOtherAccountAuto',
  components: { AsnStatus },
  props: {
    layout: { type: String, default: 'split' },     // split＝電腦、stack＝手機（填別的值一律當 split）
    value: { type: Boolean, default: null },        // 目前的值；null＝讀不到，勾選框變灰、不打勾
    busy: { type: Boolean, default: false },        // 正在存
    msg: { type: String, default: '' },             // 讀不到或存不成的原因
  },
  emits: ['toggle'],                                // 帶出被按的勾選框，存成了才由殼改它的值
  setup(props) {
    return { stack: useStack(props), OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE }
  },
  template: `<section v-if="!stack" class="set-card" :aria-label="OTHER_ACCOUNT_AUTO_LABEL">
      <label class="chk"><input type="checkbox" :checked="value === true" :disabled="busy || value === null" @change="$emit('toggle', $event.target)" :aria-label="OTHER_ACCOUNT_AUTO_LABEL" /><span>{{ OTHER_ACCOUNT_AUTO_LABEL }}</span></label>
      <small>{{ OTHER_ACCOUNT_AUTO_NOTE }}</small>
      <asn-status kind="fail" v-if="msg" :text="msg"></asn-status>
    </section>
    <div v-else class="m-card m-form">
      <label class="m-check"><span>{{ OTHER_ACCOUNT_AUTO_LABEL }}</span><input type="checkbox" :checked="value === true" :disabled="busy || value === null" @change="$emit('toggle', $event.target)"></label>
      <small class="m-fine">{{ OTHER_ACCOUNT_AUTO_NOTE }}</small>
      <asn-status kind="fail" v-if="msg" :text="msg"></asn-status>
    </div>`,
}
