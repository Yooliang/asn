import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { autoAvatarDataUrl } from '../lib/avatar/avatar.mjs'
import { currentAvatarStyle } from '../lib/avatar/avatar-style.mjs'
import { AVATAR_STYLE_TEXT, avatarStyleOf } from '../lib/avatar/avatar-styles.mjs'
import { NOW_PLAYING_TEXT } from '../lib/roster/now-playing.mjs'
import { SAVE_FAIL_ACTION, SAVE_FAIL_ACTION_BUSY } from '../lib/settings/save-health.mjs'
import { WEB_LOCK_TEXT } from '../lib/settings/web-lock.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'

const STYLE_ROW_INFO = `<span class="avs-pv"><img :src="styleThumb" alt=""></span>
        <span class="avs-tx"><b>{{ AVATAR_STYLE_TEXT.title }}</b><span>{{ styleName }}</span></span>`

export const AsnProfilePanel = {
  name: 'AsnProfilePanel',
  components: { AsnButton, AsnNote, AsnStatus, AsnSettingRow, AsnSettingSection, AsnToggle },
  props: {
    meAv: { type: String, default: '' },
    avSelf: { type: String, default: '' },
    status: { type: String, default: '' },
    avBusy: { type: Boolean, default: false },
    hasUpload: { type: Boolean, default: false },
    avMsg: { type: String, default: '' },
    name: { type: String, default: '' },
    nameDraft: { type: String, default: '' },
    nameErr: { type: String, default: '' },
    nameBusy: { type: Boolean, default: false },
    nameUnsaved: { type: Boolean, default: false },
    accountText: { type: String, default: '' },
    accountNotes: { type: Array, default: () => [] },
    accountError: { type: String, default: '' },
    statusValue: { type: String, default: '' },
    statusOptions: { type: Object, default: () => ({}) },
    psm: { type: String, default: '' },
    loggingOut: { type: Boolean, default: false },
    locked: { type: Boolean, default: false },
    nowPlayingRow: { type: Boolean, default: false },
    nowPlaying: { type: Boolean, default: false },
  },
  emits: ['pick-avatar', 'remove-avatar', 'open-avatar-style', 'commit-name', 'logout','update:nameDraft', 'update:statusValue', 'update:psm', 'now-playing'],
  setup(props, { emit }) {
    const { computed, ref } = globalThis.Vue
    const fileEl = ref(null)
    const model = key => computed({ get: () => props[key], set: v => emit(`update:${key}`, v) })
    const styleThumb = computed(() => autoAvatarDataUrl(props.avSelf))
    const styleName = computed(() => avatarStyleOf(currentAvatarStyle()).name)
    return { fileEl, nameModel: model('nameDraft'), statusModel: model('statusValue'), psmModel: model('psm'), AVATAR_STYLE_TEXT, NOW_PLAYING_TEXT, SAVE_FAIL_ACTION, SAVE_FAIL_ACTION_BUSY, WEB_LOCK_TEXT, styleThumb, styleName }
  },
  template: `    <slot name="login"></slot>
    <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" hidden @change="$emit('pick-avatar', $event)">
    <div class="m-card m-card-av">
      <button class="m-av-big" type="button" :disabled="avBusy || locked" aria-label="換大頭貼" @click="fileEl.click()"><img class="m-pic m-pic-lg" :class="'st-' + status" :src="meAv" alt="" width="112" height="112"></button>
      <p class="m-who">{{ name }}</p>
      <p class="m-hint">{{ locked ? WEB_LOCK_TEXT.avatar : '點一下換大頭貼' }}</p>
      <button class="m-link" type="button" v-if="hasUpload" :disabled="avBusy || locked" @click="$emit('remove-avatar')">改回自動產生</button>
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
      <asn-status v-if="nameBusy" kind="busy" :text="SAVE_FAIL_ACTION_BUSY"></asn-status>
      <asn-status v-else-if="nameErr" kind="fail" role="alert" :text="nameErr"></asn-status>
      <asn-button v-if="nameUnsaved && !nameBusy" level="text" @click="$emit('commit-name')">{{ SAVE_FAIL_ACTION }}</asn-button>
      <p class="m-acct">{{ accountText }}</p>
      <asn-note v-for="n in accountNotes" :key="n">{{ n }}</asn-note>
      <asn-status v-if="accountError" kind="unreadable" :text="accountError"></asn-status>
    </div>
    <div class="m-card m-form">
      <label>狀態<select class="set-sel" v-model="statusModel"><option v-for="(label, key) in statusOptions" :key="key" :value="key">{{ label }}</option></select><small v-if="locked" class="m-fine">{{ WEB_LOCK_TEXT.status }}</small></label>
      <label>個人訊息<input class="set-input" v-model="psmModel" maxlength="60" :disabled="locked" placeholder="輸入個人訊息" enterkeyhint="done" @keydown.enter="$event.target.blur()"><small v-if="locked" class="m-fine">{{ WEB_LOCK_TEXT.psm }}</small></label>
    </div>
    <div v-if="nowPlayingRow" class="asn-notify-card is-stack">
      <asn-setting-section>
        <asn-setting-row :label="NOW_PLAYING_TEXT.label" :help="locked ? WEB_LOCK_TEXT.nowPlaying : NOW_PLAYING_TEXT.note">
          <asn-toggle :model-value="nowPlaying" :aria-label="NOW_PLAYING_TEXT.label" :disabled="locked" @change="v => $emit('now-playing', v)"></asn-toggle>
        </asn-setting-row>
      </asn-setting-section>
    </div>
    <slot name="logout"><div class="m-logout">
      <asn-button state="danger" :disabled="loggingOut" @click="$emit('logout')">登出</asn-button>
    </div></slot>
`,
}
