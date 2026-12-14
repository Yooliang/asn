// 電腦版名單上的群組頭像（#3003）：群組名第一個字、依名字上色，釘選時疊圖釘。「對話」分頁與夥伴頁「未讀」組同一份。
// 跟 avatar-badge.mjs 一樣不取用 Vue（node 測試要能載入）
import { PinDot } from '../chat/pin-dot.mjs'
import { roomHue, roomInitial } from '../rooms/groups.mjs'

export const AsnRoomAvatar = {
  name: 'AsnRoomAvatar',
  components: { PinDot },
  props: {
    name: { type: String, default: '' },
    pinned: { type: Boolean, default: false },
  },
  computed: {
    hue() { return roomHue(this.name) },
    initial() { return roomInitial(this.name) },
  },
  template: `<span class="room-av-wrap"><span class="dp xs room-av st-online" :style="{ '--h': hue }" aria-hidden="true"><span>{{ initial }}</span></span><pin-dot v-if="pinned"></pin-dot></span>`,
}
