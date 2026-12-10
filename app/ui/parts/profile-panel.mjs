// 「個人」頁共用元件 AsnProfilePanel（#1763 C5，規格 U7）：電腦設定（lib/settings/settings-panel.mjs 的 me 頁）與手機設定（m.html 的 settingCat === 'me'）都用這一個。
// 這個元件只負責畫與發事件：不碰 Tauri、不存任何東西、不自己驗證。驗證與存檔全留在殼裡（沒有動）：
//   名字：手機 m.js 的 commitName（onboard.checkName）；電腦在 lib/account/login-panel.mjs 的 LoginPanel（同一個 checkName）。
//   AI 叫醒上限：手機 m.js 的 commitWake；電腦在 LoginPanel（同一個 checkAiWakeLimit，規則沒動）。
//   登出：手機 m.js 的 doLogout；電腦在 LogoutPanel（二次確認照舊）。
//   大頭貼：選檔後的裁切與上傳流程兩邊各留各的（電腦 panel.js、手機 m.js 的 pickAvatar）；元件只把 change 事件原封送出（pick-avatar）。
// 版面照殼的 data-layout（shells/platform-attrs.mjs）：
//   split＝電腦：登入狀態＋名字＋上限（LoginPanel，由殼用 login 插槽放進來）→ 大頭貼 → 正在聽的歌（電腦限定）→ 登出（LogoutPanel，logout 插槽）。
//   stack＝手機：大頭貼卡（名字、換大頭貼）→ 表單卡（名字、上限、帳號、狀態、個人訊息）→ 登出。
// LoginPanel／LogoutPanel 自己呼叫 Rust 指令（lib/core/tauri.mjs），parts/ 不能 import 它，所以用插槽由電腦殼放進來，沒有重寫。
// 這一張只搬不改：兩種版面的標籤、順序、字都跟搬家前逐字相同；沿用原本的 class（av-set、m-card-av 等），沒有搬動樣式，所以沒有 CSS 要搬。
// 手機的輸入框原本是 v-model：這裡用 computed 的 get／set 包住（讀 props、寫就送 update 事件），仍是 v-model，不會多寫 HTML 屬性。
import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AI_WAKE_LIMIT_LABEL, AI_WAKE_LIMIT_NOTE } from '../lib/settings/ai-wake-limit.mjs'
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
  components: { AsnButton, AsnNote, AsnStatus },
  props: {
    layout: { type: String, default: 'split' },                               // split＝電腦、stack＝手機（填別的值一律當 split）
    meAv: { type: String, default: '' },                                      // 我的大頭貼圖片網址
    avSelf: { type: String, default: '' },                                    // 我的代號（節點/視窗名）：頭像風格列的小圖用
    status: { type: String, default: '' },                                    // 我的狀態（大頭貼外框顏色用）：電腦是 st.status，手機是 me.status
    avBusy: { type: Boolean, default: false },                                // 大頭貼正在上傳或移除（按鈕變灰）
    hasUpload: { type: Boolean, default: false },                             // 目前用的是不是自己上傳的大頭貼
    avMsg: { type: String, default: '' },                                     // 大頭貼那一句結果
    nowPlaying: { type: Boolean, default: false },                            // （電腦限定）「顯示正在聽的歌」現值
    name: { type: String, default: '' },                                      // （手機）我的名字（大頭貼卡上顯示）
    nameDraft: { type: String, default: '' },                                 // （手機）名字輸入框
    nameErr: { type: String, default: '' },                                   // （手機）名字錯誤訊息
    wakeDraft: { type: String, default: '20' },                               // （手機）AI 叫醒上限輸入框
    wakeErr: { type: String, default: '' },                                   // （手機）上限錯誤訊息
    signedIn: { type: Boolean, default: false },                              // （手機）有沒有登入（沒登入不顯示上限）
    accountText: { type: String, default: '' },                               // （手機）「已登入：…」或「尚未登入」
    accountNotes: { type: Array, default: () => [] },
    accountError: { type: String, default: '' },
    statusValue: { type: String, default: '' },                               // （手機）狀態下拉的現值
    statusOptions: { type: Object, default: () => ({}) },                     // （手機）狀態下拉的選項 { 鍵: 字 }
    psm: { type: String, default: '' },                                       // （手機）個人訊息
    loggingOut: { type: Boolean, default: false },                            // （手機）正在登出（按鈕變灰）
  },
  emits: ['pick-avatar', 'remove-avatar', 'open-avatar-style', 'now-playing','commit-name', 'commit-wake', 'logout','update:nameDraft','update:wakeDraft', 'update:statusValue', 'update:psm'],
  setup(props, { emit }) {
    const { computed, ref } = globalThis.Vue
    const stack = useStack(props)
    const fileEl = ref(null)
    const model = key => computed({ get: () => props[key], set: v => emit(`update:${key}`, v) })
    const styleThumb = computed(() => autoAvatarDataUrl(props.avSelf))
    const styleName = computed(() => avatarStyleOf(currentAvatarStyle()).name)
    return { stack, fileEl, nameModel: model('nameDraft'), wakeModel: model('wakeDraft'), statusModel: model('statusValue'), psmModel: model('psm'), AI_WAKE_LIMIT_LABEL, AI_WAKE_LIMIT_NOTE, AVATAR_STYLE_TEXT, NOW_PLAYING_TEXT, styleThumb, styleName }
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
      <label class="chk"><input type="checkbox" :checked="nowPlaying" @change="$emit('now-playing', $event.target.checked)" :aria-label="NOW_PLAYING_TEXT.label" /><span>{{ NOW_PLAYING_TEXT.label }}</span></label>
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
      <label v-if="signedIn">{{ AI_WAKE_LIMIT_LABEL }}<input class="set-input" type="number" inputmode="numeric" min="0" max="200" step="1" v-model="wakeModel" enterkeyhint="done" @change="$emit('commit-wake')" @keydown.enter="$event.target.blur()"><small class="m-fine">{{ AI_WAKE_LIMIT_NOTE }}</small></label>
      <p class="m-err" v-if="wakeErr" role="alert">{{ wakeErr }}</p>
      <p class="m-acct">{{ accountText }}</p>
      <asn-note v-for="n in accountNotes" :key="n">{{ n }}</asn-note>
      <asn-status v-if="accountError" kind="unreadable" :text="accountError"></asn-status>
      <label data-toast-anchor="foot">狀態<select class="set-sel" v-model="statusModel"><option v-for="(label, key) in statusOptions" :key="key" :value="key">{{ label }}</option></select></label>
      <label data-toast-anchor="foot">個人訊息<input class="set-input" v-model="psmModel" maxlength="60" placeholder="輸入個人訊息" enterkeyhint="done" @keydown.enter="$event.target.blur()"></label>
    </div>
    <!-- 登出在「個人」內頁最下面（#1093：不放在設定列表）。狀態、個人訊息、登出三處同名的 foot 錨點，結果提示當成一組（上緣取最高的）放在它們上方 -->
    <slot name="logout"><div class="m-logout" data-toast-anchor="foot">
      <asn-button state="danger" :disabled="loggingOut" @click="$emit('logout')">登出</asn-button>
    </div></slot>
  </template>`,
}
