import { LineIcon } from '../lib/chat/line-icons.mjs'

export const AsnPhoneTabs = {
  name: 'AsnPhoneTabs',
  components: { 'line-icon': LineIcon },
  props: {
    tabs: { type: Array, required: true },
    cur: { type: String, default: '' },
    indicator: { type: Number, default: 0 },
    dragging: { type: Boolean, default: false },
    labelOf: { type: Function, default: t => t },
    iconOf: { type: Function, default: () => '' },
    dotOf: { type: Function, default: () => false },
  },
  emits: ['pick'],
  template: `<nav class="m-tabs" :class="{ dragging }" role="tablist" aria-label="大分頁">
    <i class="m-ind" :style="{ transform: 'translateX(' + indicator * 100 + '%)' }" aria-hidden="true"></i>
    <button v-for="t in tabs" :key="t" type="button" role="tab" :data-tab="t" :class="{ on: cur === t }" :aria-selected="cur === t" @click="$emit('pick', t)"><line-icon class="m-tab-ic" :name="iconOf(t)" :size="18"></line-icon><span>{{ labelOf(t) }}</span><i class="red" v-if="dotOf(t)"></i></button>
  </nav>`,
}

export const AsnPhoneHead = {
  name: 'AsnPhoneHead',
  props: {
    chat: { type: Boolean, default: false },
    back: { type: Boolean, default: false },
    avatar: { type: String, default: '' },
    avatarClass: { type: String, default: '' },
    title: { type: String, default: '' },
    sub: { type: String, default: '' },
  },
  emits: ['back', 'avatar'],
  template: `<header class="m-head" :class="{ 'm-chathead': chat }" data-tauri-drag-region>
    <button v-if="back" class="m-icon-btn" type="button" aria-label="返回" @click="$emit('back')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M15 4.5L7.5 12 15 19.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <button v-else-if="avatar" class="m-me" type="button" aria-label="設定" @click="$emit('avatar')"><img class="m-pic" :class="avatarClass" :src="avatar" alt="" width="44" height="44"></button>
    <slot v-if="$slots.default"></slot>
    <div v-else class="m-head-tx">
      <div class="m-title">{{ title }}</div>
      <slot name="sub"><div class="m-conn" v-if="sub"><span class="m-conn-tx">{{ sub }}</span></div></slot>
    </div>
    <slot name="right"></slot>
  </header>`,
}

export const AsnPhonePlus = {
  name: 'AsnPhonePlus',
  props: {
    open: { type: Boolean, default: false },
    badge: { type: Number, default: 0 },
  },
  emits: ['toggle', 'close', 'pick'],
  template: `<div class="m-plus-wrap">
    <button class="m-icon-btn" type="button" :aria-label="badge ? '新增，' + badge + ' 個終端等你回答' : '新增'" :title="badge ? '新增（' + badge + ' 個終端等你回答）' : null" aria-haspopup="menu" :aria-expanded="open" @click="$emit('toggle')"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M12 4.5v15M4.5 12h15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg><span class="term-badge" v-if="badge" aria-hidden="true">{{ badge }}</span></button>
    <div class="m-plus-back" v-if="open" @click="$emit('close')"></div>
    <div class="m-plus-menu" v-if="open" role="menu">
      <button type="button" role="menuitem" @click="$emit('pick', 'create')">建立群組</button>
      <button type="button" role="menuitem" @click="$emit('pick', 'join')">加入群組／貼邀請碼</button>
      <button type="button" role="menuitem" @click="$emit('pick', 'launch')">開新夥伴</button>
    </div>
  </div>`,
}
