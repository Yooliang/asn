// 電腦窄版對話頁的標題列元件（#3179 階段 4 的 PR-1；掛上去是 PR-2）：長相與手機對話頁（pages/m/m.html 的標題列）一樣——
// 左上返回箭頭、現代外觀的置中名牌（頭像、名字、哪台電腦・狀態）、看終端、群組的「N 人離線」、LINE 外觀的通話／喚醒、頭像、名字與狀態行、右上 ⋯。
// 用的 class 全是手機樣式表（themes/base/mobile.css 的 .m-*）現成的，不另造樣式；要不要顯示、字寫什麼都來自 narrowHeadView（lib/roster/narrow-chat-view.mjs），
// 這裡只負責畫出來與發事件：back、more、term、offline（開關名單）、pick-offline（點名單裡的人）、call、wake。手機改了標題列，由 narrow-phone-drift.test.mjs 逼這裡跟著改。
import { emo } from '../chat/text.mjs'
import { LineIcon } from '../chat/line-icons.mjs'

const BACK_ARIA = '回夥伴'   // 手機的字（對話頁是夥伴名單的下一層）；窄版返回的也是名單，字不另改
const MORE_ARIA = '更多操作'

const TEMPLATE = `
<header class="m-head m-chathead" :class="view.rootClass">
  <button class="m-icon-btn m-back" type="button" :aria-label="BACK_ARIA" :title="BACK_ARIA" @click="$emit('back')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M15 4.5L7.5 12 15 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <button class="m-plate" type="button" :class="{ 'is-offline': view.plate.offline }" :aria-label="view.plate.aria" :disabled="view.plate.disabled" @click="$emit('more')"><img class="m-plate-pic" :class="'st-' + friend.status" :src="avatar" alt="" width="28" height="28"><b class="m-plate-name" v-html="emo(view.plate.name)"></b><small class="m-plate-sub" v-if="view.plate.sub"><template v-if="view.plate.busyTag">{{ view.plate.machine }}{{ view.plate.machine ? '・' : '' }}<span class="l-busy">{{ view.plate.state }}</span></template><template v-else>{{ view.plate.sub }}</template></small><small class="m-plate-count" v-if="view.plate.count">{{ view.plate.count }}</small></button>
  <button class="m-icon-btn m-head-term" type="button" v-if="view.term" :class="{ on: view.term.on }" :aria-label="view.term.label" :title="view.term.label" @click="$emit('term')"><line-icon :name="view.term.line"></line-icon></button>
  <div class="m-head-offline" v-if="view.offline">
    <button class="m-offline-btn" type="button" aria-haspopup="true" :aria-expanded="offlineOpen" :aria-label="view.offline.aria" :title="view.offline.title" @click="$emit('offline')">{{ view.offline.label }}</button>
    <div class="m-plus-back" v-if="offlineOpen" @click="$emit('offline')"></div>
    <ul class="m-plus-menu m-offline-menu" v-if="offlineOpen" role="group" aria-label="離線的成員"><li v-for="it in view.offline.items" :key="it.key || it.label" :class="{ 'mem-pick': it.key }" :role="it.key ? 'button' : null" :tabindex="it.key ? 0 : null" :aria-label="it.key ? '開啟和 ' + it.label + ' 的對話' : null" @click="$emit('pick-offline', it)" @keydown.enter.prevent="$emit('pick-offline', it)" @keydown.space.prevent="$emit('pick-offline', it)">{{ it.label }}</li></ul>
  </div>
  <button class="m-icon-btn m-head-call" type="button" v-if="view.call" :disabled="view.call.disabled" aria-label="通話" title="通話" @click="$emit('call')"><line-icon name="call" :size="22"></line-icon></button>
  <button class="m-icon-btn m-head-call m-head-wake" type="button" v-if="view.wake" aria-label="喚醒" title="喚醒" @click="$emit('wake')"><line-icon name="wake" :size="22"></line-icon></button>
  <img class="m-pic" :class="'st-' + friend.status" :src="avatar" alt="" width="44" height="44">
  <div class="m-head-tx">
    <div class="m-title" v-html="emo(friend.nick)"></div>
    <div class="m-conn" v-if="view.status.kind !== 'friend'"><span class="m-conn-tx">{{ view.status.text }}</span></div>
    <div class="m-conn" v-else><span class="m-conn-tx">{{ view.status.text }}<template v-if="view.status.psm"> · <span v-html="emo(view.status.psm)"></span></template></span></div>
  </div>
  <button class="m-icon-btn m-head-more" type="button" :aria-label="MORE_ARIA" v-if="view.more" @click="$emit('more')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><circle cx="5" cy="12" r="2.4" fill="currentColor"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/><circle cx="19" cy="12" r="2.4" fill="currentColor"/></svg></button>
</header>`

/**
 * <narrow-chat-head :view="narrowHeadView(...)" :friend="friend" :avatar="頭像網址" :offline-open="名單開著嗎" @back @more @term @offline @pick-offline @call @wake>
 * view 是 narrowHeadView 的結果（非 null）；friend 只用來取狀態（頭像外框顏色）與名字。
 */
export const NarrowChatHead = {
  name: 'NarrowChatHead',
  components: { LineIcon },
  props: {
    view: { type: Object, required: true },
    friend: { type: Object, required: true },
    avatar: { type: String, default: '' },
    offlineOpen: { type: Boolean, default: false },
  },
  emits: ['back', 'more', 'term', 'offline', 'pick-offline', 'call', 'wake'],
  setup() { return { emo, BACK_ARIA, MORE_ARIA } },
  template: TEMPLATE,
}

// 給守門測試對照手機原始碼用：標題列的範本原文
export const NARROW_HEAD_TEMPLATE = TEMPLATE
