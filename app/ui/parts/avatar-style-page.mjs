// 「頭像風格」頁 AsnAvatarStylePage（#2826）：電腦設定（lib/settings/settings-panel.mjs）與手機內頁（pages/m/m.html）用這一份。
//   split＝電腦（上方「‹ 個人」；標題在設定頁自己的標頭）、stack＝手機（返回鈕在內頁標頭，這裡不畫）。
// 點了就生效：這裡只畫與送事件（pick／back），存檔由殼呼叫 setAvatarStyle。
import { AsnButton, AsnHelp } from '../lib/core/ui-kit.mjs'
import { autoAvatarDataUrl } from '../lib/avatar/avatar.mjs'
import { avatarStyleBroken, currentAvatarStyle, loadAvatarStyle } from '../lib/avatar/avatar-style.mjs'
import { AVATAR_CREDITS, AVATAR_STYLES, AVATAR_STYLE_TEXT, DEFAULT_AVATAR_STYLE } from '../lib/avatar/avatar-styles.mjs'
import { DEVICE_TEXT } from '../lib/device/device-order.mjs'
import { useStack } from './layout.mjs'

export const AsnAvatarStylePage = {
  name: 'AsnAvatarStylePage',
  components: { AsnButton, AsnHelp },
  props: {
    layout: { type: String, default: 'split' },     // split＝電腦、stack＝手機（填別的值一律當 split）
    self: { type: String, default: '' },            // 自己的代號（節點/視窗名）：大圖畫自己
    mates: { type: Array, default: () => [] },      // 名單前幾位夥伴的代號：下面的小圖
  },
  emits: ['pick', 'back'],
  setup(props) {
    const { computed } = globalThis.Vue
    const stack = useStack(props)
    // 打開這一頁才載入其餘風格的檔；載到之前那一格先畫預設，載到自己重畫
    for (const s of AVATAR_STYLES) void loadAvatarStyle(s.id)
    const current = computed(() => currentAvatarStyle())
    const cards = computed(() => AVATAR_STYLES.map(s => ({
      ...s,
      broken: avatarStyleBroken(s.id),
      big: autoAvatarDataUrl(props.self, s.id),
      others: props.mates.map(id => autoAvatarDataUrl(id, s.id)),
    })))
    return { stack, current, cards, AVATAR_CREDITS, AVATAR_STYLE_TEXT, DEFAULT_AVATAR_STYLE, DEVICE_TEXT }
  },
  template: `<div class="avs-page" :class="stack ? 'is-stack' : 'is-split'">
      <div class="avs-head">
        <asn-button v-if="!stack" class="dv-back" @click="$emit('back')">{{ DEVICE_TEXT.backMark }} {{ AVATAR_STYLE_TEXT.parent }}</asn-button>
        <asn-help :text="AVATAR_STYLE_TEXT.help" :label="AVATAR_STYLE_TEXT.helpLabel"></asn-help>
      </div>
      <div class="avs-grid" role="radiogroup" :aria-label="AVATAR_STYLE_TEXT.title">
        <!-- 內層類名一律帶 avs-：全站有 .lic{display:none} 這類短名稱規則，撞到就整個不見 -->
        <label v-for="s in cards" :key="s.id" class="avs-card" :class="{ on: s.id === current, 'avs-off': s.broken }" :data-style="s.id">
          <input type="radio" name="avatar-style" :value="s.id" :checked="s.id === current" :disabled="s.broken" @change="$emit('pick', s.id)">
          <span class="avs-ck" v-if="s.id === current" aria-hidden="true">✓</span>
          <span class="avs-big"><img :src="s.big" alt=""></span>
          <span class="avs-nm">{{ s.name }}<small v-if="s.id === DEFAULT_AVATAR_STYLE">{{ AVATAR_STYLE_TEXT.preset }}</small></span>
          <span class="avs-lic" :class="{ 'avs-by': s.credit }">{{ s.broken ? AVATAR_STYLE_TEXT.broken : s.license }}</span>
          <span class="avs-others" v-if="s.others.length"><img v-for="(src, i) in s.others" :key="i" :src="src" alt=""></span>
        </label>
      </div>
      <p class="avs-credit" v-for="c in AVATAR_CREDITS" :key="c">{{ c }}</p>
    </div>`,
}
