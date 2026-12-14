import { AsnToggle } from './setting-parts.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { autoAvatarDataUrl } from '../lib/avatar/avatar.mjs'
import { currentAvatarStyle } from '../lib/avatar/avatar-style.mjs'
import { AVATAR_STYLE_TEXT, avatarStyleOf } from '../lib/avatar/avatar-styles.mjs'
import { NOW_PLAYING_TEXT } from '../lib/roster/now-playing.mjs'
import { useStack } from './layout.mjs'

export const PROFILE_LAYOUTS = Object.freeze(['split', 'stack'])

// 「頭像風格」入口列（#2826）：小圖畫自己在目前風格下的樣子（有上傳大頭貼也一樣）、旁邊寫目前的風格。
// 進下一頁的按法照各版面的慣例：電腦在右側放共用按鈕，手機整列可點。
const STYLE_ROW_INFO = `<span class="avs-pv"><img :src="styleThumb" alt=""></span>
        <span class="avs-tx"><b>{{ AVATAR_STYLE_TEXT.title }}</b><span>{{ styleName }}</span></span>`

export const AsnProfilePanel = {
  name: 'AsnProfilePanel',
  components: { AsnButton, AsnNote, AsnStatus, AsnToggle },
  props: {
    layout: { type: String, default: 'split' },
    meAv: { type: String, default: '' },
    avSelf: { type: String, default: '' },
    status: { type: String, default: '' },
    avBusy: { type: Boolean, default: false },
    hasUpload: { type: Boolean, default: false },
    avMsg: { type: String, default: '' },
    nowPlaying: { type: Boolean, default: false },
    name: { type: String, default: '' },
    nameDraft: { type: String, default: '' },
    nameErr: { type: String, default: '' },
    accountText: { type: String, default: '' },
    accountNotes: { type: Array, default: () => [] },
    accountError: { type: String, default: '' },
    statusValue: { type: String, default: '' },
    statusOptions: { type: Object, default: () => ({}) },
    psm: { type: String, default: '' },
    loggingOut: { type: Boolean, default: false },
  },
  emits: ['pick-avatar', 'remove-avatar', 'open-avatar-style', 'now-playing','commit-name', 'logout','update:nameDraft', 'update:statusValue', 'update:psm'],
  setup(props, { emit }) {
    const { computed, ref } = globalThis.Vue
    const stack = useStack(props)
    const fileEl = ref(null)
    const model = key => computed({ get: () => props[key], set: v => emit(`update:${key}`, v) })
    const styleThumb = computed(() => autoAvatarDataUrl(props.avSelf))
    const styleName = computed(() => avatarStyleOf(currentAvatarStyle()).name)
    return { stack, fileEl, nameModel: model('nameDraft'), statusModel: model('statusValue'), psmModel: model('psm'), AVATAR_STYLE_TEXT, NOW_PLAYING_TEXT, styleThumb, styleName }
  },
  template: `<template v-if="!stack">
    <slot name="login"></slot>
    <div class="av-set">
      <b>大頭貼</b>
      <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" hidden @change="$emit('pick-avatar', $event)">
      <div class="av-row">
        <div class="dp" :class="'st-' + status"><span><img :src="meAv" alt="我的大頭貼"></span></div>
        <div class="av-btns">
          <asn-button @click="fileEl.click()" :disabled="avBusy">選擇圖片…</asn-button>
          <asn-button @click="$emit('remove-avatar')" :disabled="avBusy || !hasUpload">移除，改回自動產生</asn-button>
        </div>
      </div>
      <small role="status">{{ avMsg || (hasUpload ? '目前用的是這台設備上傳的大頭貼。' : '目前用的是自動產生的大頭貼。') }}</small>
      <div class="avs-row">
        ${STYLE_ROW_INFO}
        <asn-button :aria-label="AVATAR_STYLE_TEXT.change + AVATAR_STYLE_TEXT.title" @click="$emit('open-avatar-style')">{{ AVATAR_STYLE_TEXT.change }}</asn-button>
      </div>
    </div>
    <div class="np-set">
      <b>{{ NOW_PLAYING_TEXT.title }}</b>
      <asn-toggle :model-value="nowPlaying === true" :label="NOW_PLAYING_TEXT.label" @change="on => $emit('now-playing', on)"></asn-toggle>
      <small>{{ NOW_PLAYING_TEXT.note }}</small>
    </div>
    <slot name="logout"></slot>
  </template>
  <template v-else>
    <slot name="login"></slot>
    <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" hidden @change="$emit('pick-avatar', $event)">
    <div class="m-card m-card-av">
      <button class="m-av-big" type="button" :disabled="avBusy" aria-label="換大頭貼" @click="fileEl.click()"><img class="m-pic m-pic-lg" :class="'st-' + status" :src="meAv" alt="" width="112" height="112"></button>
      <p class="m-who">{{ name }}</p>
      <p class="m-hint">點一下換大頭貼</p>
      <button class="m-link" type="button" v-if="hasUpload" :disabled="avBusy" @click="$emit('remove-avatar')">改回自動產生</button>
      <p class="m-note" v-if="avMsg" role="status">{{ avMsg }}</p>
    </div>
    <div class="avs-rows">
      <button type="button" class="avs-row" @click="$emit('open-avatar-style')">
        ${STYLE_ROW_INFO}
        <span class="avs-chev" aria-hidden="true">›</span>
      </button>
    </div>
    <div class="m-card m-form">
      <label>我的名字<input class="set-input" v-model="nameModel" maxlength="40" enterkeyhint="done" @change="$emit('commit-name')" @keydown.enter="$event.target.blur()"><small class="m-fine">帳號的名字，所有設備共用，改了每台設備都會跟著變。</small></label>
      <p class="m-err" v-if="nameErr" role="alert">{{ nameErr }}</p>
      <p class="m-acct">{{ accountText }}</p>
      <asn-note v-for="n in accountNotes" :key="n">{{ n }}</asn-note>
      <asn-status v-if="accountError" kind="unreadable" :text="accountError"></asn-status>
    </div>
    <div class="m-card m-form">
      <label data-toast-anchor="foot">狀態<select class="set-sel" v-model="statusModel"><option v-for="(label, key) in statusOptions" :key="key" :value="key">{{ label }}</option></select></label>
      <label data-toast-anchor="foot">個人訊息<input class="set-input" v-model="psmModel" maxlength="60" placeholder="輸入個人訊息" enterkeyhint="done" @keydown.enter="$event.target.blur()"></label>
    </div>
    <!-- 登出在「個人」內頁最下面（#1093：不放在設定列表）。狀態、個人訊息、登出三處同名的 foot 錨點，結果提示當成一組（上緣取最高的）放在它們上方 -->
    <slot name="logout"><div class="m-logout" data-toast-anchor="foot">
      <asn-button state="danger" :disabled="loggingOut" @click="$emit('logout')">登出</asn-button>
    </div></slot>
  </template>`,
}
