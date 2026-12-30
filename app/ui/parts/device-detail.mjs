import { AsnButton, AsnActions, AsnConfirm, AsnHelp, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { DeviceIdentity, IDENTITY_TEXT } from '../lib/device/device-identity.mjs'
import { ACTION_TEXT, DETAIL_BUDDIES_SHOWN, DEVICE_DETAIL_TEXT, DEVICE_TEXT, canRemoveRow, canShowBackRow } from '../lib/device/device-order.mjs'
import { NAME_MAX, deviceNameError } from '../lib/device/device-known.mjs'
import { REPLACE_TEXT } from '../lib/device/device-replace.mjs'
import { ADD_TEXT } from '../lib/account/add-device.mjs'
import { useStack } from './layout.mjs'
import { AsnDeviceAuth, AsnDeviceTabs, showsAuth } from './device-auth.mjs'
import { authWant, takeAuthWant } from '../lib/device/auth-jump.mjs'
import { AsnDeviceBuddy } from './device-buddy.mjs'
import { AsnDeviceDesk } from './device-desk.mjs'
import { AsnPageHead } from './page-head.mjs'

export const DEVICE_DETAIL_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnDeviceDetail = {
  name: 'AsnDeviceDetail',
  components: { AsnButton, AsnActions, AsnConfirm, AsnHelp, AsnNote, AsnStatus, DeviceIdentity, AsnDeviceAuth, AsnDeviceTabs, AsnDeviceBuddy, AsnDeviceDesk, AsnPageHead },
  props: {
    dev: { type: Object, required: true },
    layout: { type: String, default: 'split' },
    known: { type: Object, default: null },
    deviceFp: { type: String, default: '' },
    knownSt: { type: Object, default: null },
    quota: { type: Object, default: null },
    quotaText: { type: Object, default: () => ({}) },
    accounts: { type: Object, default: null },
    guided: { type: Boolean, default: false },
    asnUpdate: { type: Object, default: null },
    avatarOf: { type: Function, default: null },
    pane: { type: String, default: '' },
    extraTabs: { type: Boolean, default: false },
    usageTab: { type: Boolean, default: false },
    head: { type: Object, default: null },
    askRemove: { type: Boolean, default: false },
    renaming: { type: Boolean, default: false },
    renameLocked: { type: String, default: '' },
    revocable: { type: Boolean, default: false },
    askRevoke: { type: Boolean, default: false },
    revokeBusy: { type: Boolean, default: false },
    revokeNote: { type: String, default: '' },
    revokeKind: { type: String, default: 'fail' },
    nameModel: { type: String, default: '' },
    nameHint: { type: String, default: '' },
    renameFail: { type: String, default: '' },
    nameErr: { type: String, default: '' },
    nameBusy: { type: Boolean, default: false },
    renameTexts: { type: Object, default: () => ({}) },
    error: { type: String, default: '' },
    knownError: { type: String, default: '' },
    note: { type: String, default: '' },
    mmOpenModel: { type: Boolean, default: false },
    mmEmailModel: { type: String, default: '' },
    mmKeyModel: { type: String, default: '' },
  },
  emits: ['back', 'act', 'pane', 'rename-start', 'rename-save', 'rename-cancel', 'show-back', 'remove-ask', 'remove-yes', 'remove-no', 'revoke-ask', 'revoke-yes', 'revoke-no', 'mm-add', 'asn-update', 'buddy', 'update:nameModel', 'update:mmOpenModel', 'update:mmEmailModel', 'update:mmKeyModel'],
  setup(props, { emit }) {
    const { computed, nextTick, ref, watch } = globalThis.Vue
    const stack = useStack(props)
    const act = (op, value) => emit('act', op, value)
    const renameText = computed({ get: () => props.nameModel, set: v => emit('update:nameModel', v) })
    const mmOpen = computed({ get: () => props.mmOpenModel, set: v => emit('update:mmOpenModel', v) })
    const mmEmail = computed({ get: () => props.mmEmailModel, set: v => emit('update:mmEmailModel', v) })
    const mmKey = computed({ get: () => props.mmKeyModel, set: v => emit('update:mmKeyModel', v) })
    const curCanRemove = computed(() => canRemoveRow(props.dev))
    const curCanShowBack = computed(() => canShowBackRow(props.dev))
    const renameBox = ref(null)
    const show = el => el?.scrollIntoView?.({ block: 'nearest' })
    watch(() => props.renaming, on => { if (on) void nextTick(() => { const box = renameBox.value; box?.focus(); box?.select(); show(box?.form) }) })
    const dnBad = computed(() => deviceNameError(props.nameModel))
    const asnShown = computed(() => true)
    const buddiesShown = computed(() => Boolean(props.dev.buddies) && !(props.guided && !props.dev.buddies.length))
    const fingerShown = computed(() => !props.dev.self && props.dev.cloud !== true && Boolean(props.known || props.knownError) && !(props.knownSt && props.known?.signed))
    const allShown = ref(false)
    const picked = ref('info')
    const authShown = computed(() => showsAuth(props.dev))
    const current = computed(() => {
      const want = props.pane || picked.value
      if (want === 'usage') return props.usageTab ? 'usage' : 'info'
      return props.pane || (want === 'auth' && authShown.value ? 'auth' : 'info')
    })
    const pick = v => { picked.value = v; emit('pane', v) }
    watch(() => props.dev.key, () => { allShown.value = false; picked.value = 'info' })
    const want = authWant()
    watch(() => [want.wantedDevice, props.dev.key, authShown.value], () => { if (takeAuthWant(want, props.dev.key, authShown.value)) pick('auth') }, { immediate: true })
    const shownBuddies = computed(() => (allShown.value ? props.dev.buddies ?? [] : (props.dev.buddies ?? []).slice(0, DETAIL_BUDDIES_SHOWN)))
    return { ADD_TEXT, renameBox, stack, act, renameText, mmOpen, mmEmail, mmKey, curCanRemove, curCanShowBack, dnBad, asnShown, buddiesShown, fingerShown, allShown, shownBuddies, authShown, current, pick, BUDDIES_SHOWN: DETAIL_BUDDIES_SHOWN, IDENTITY_TEXT, ACTION_TEXT, DEVICE_DETAIL_TEXT, DEVICE_TEXT, NAME_MAX, deviceNameError }
  },
  template: `<section class="dv-dev" v-if="!stack" :aria-label="dev.identity.title">
      <div class="dv-dev-h">
        <asn-button class="dv-back" :aria-label="DEVICE_TEXT.back" :title="DEVICE_TEXT.back" @click="$emit('back')">{{ DEVICE_TEXT.backMark }}</asn-button>
        <h3 class="dv-name">{{ dev.identity.title }}</h3>
        <span class="dv-tag kind" v-if="(dev.kindLabel || dev.kind) !== '電腦'">{{ dev.kindLabel || dev.kind }}</span>
        <span :class="['dv-tag', dev.online ? 'on' : 'off']">{{ dev.onlineText }}</span>
        <span class="dv-tag off" v-if="dev.hidden">{{ DEVICE_TEXT.hiddenTag }}</span>
      </div>
      <slot name="before"></slot>
      <asn-device-tabs :pane="current" :auth="authShown" :usage="usageTab" @pick="pick"><slot name="tabs"></slot></asn-device-tabs>
      <slot name="tasks"></slot>
      <slot name="usage" v-if="current === 'usage'"></slot>
      <asn-device-auth v-if="current === 'auth'" :dev="dev"><template #auth-side="p"><slot name="auth-side" v-bind="p"></slot></template><template #auth-row="p"><slot name="auth-row" v-bind="p"></slot></template><template #auth-new="p"><slot name="auth-new" v-bind="p"></slot></template><template #auth-more="p"><slot name="auth-more" v-bind="p"></slot></template></asn-device-auth>
      <div class="dv-cards" v-else-if="current === 'info'">
        <div class="set-card">
          <h3 class="set-h">{{ IDENTITY_TEXT.title }}</h3>
          <asn-status kind="fail" v-if="renameFail && !renaming" :text="renameFail"></asn-status>
          <device-identity :identity="dev.identity" :note="dev.reportNote ? dev.reportNote.text : ''" :kind="dev.reportNote ? dev.reportNote.kind : 'ok'"></device-identity>
        </div>
        <asn-device-desk :dev="dev" :known="known" :device-fp="deviceFp" :known-st="knownSt" :quota="quota" :quota-text="quotaText" :accounts="accounts" v-model:mm-open-model="mmOpen" v-model:mm-email-model="mmEmail" v-model:mm-key-model="mmKey" @act="act" @mm-add="$emit('mm-add')"></asn-device-desk>
        <div class="set-card dvid-actions">
          <h3 class="set-h">{{ ACTION_TEXT.title }}</h3>
          <form class="dv-rename" v-if="renaming" @submit.prevent="$emit('rename-save')">
            <input ref="renameBox" type="text" :maxlength="NAME_MAX" autocomplete="off" v-model="renameText" aria-label="這台設備的名字" />
            <small>所有設備都會顯示這個名字</small>
            <asn-status kind="fail" v-if="nameHint" :text="nameHint"></asn-status>
            <asn-status kind="fail" v-else-if="renameFail" :text="renameFail"></asn-status>
            <asn-actions class="dv-card-act"><asn-button @click="$emit('rename-cancel')">取消</asn-button><asn-button level="primary" type="submit" :disabled="!!deviceNameError(renameText) || (knownSt && knownSt.busy)">儲存</asn-button></asn-actions>
          </form>
          <div class="dv-card-act" v-else>
            <asn-button :disabled="!!renameLocked" @click="$emit('rename-start')">{{ ACTION_TEXT.rename }}</asn-button>
            <template v-if="!dev.self">
              <asn-button v-if="curCanShowBack && !askRemove" @click="$emit('show-back')">{{ DEVICE_TEXT.showBack }}</asn-button>
              <template v-if="!dev.cloudOnly"><asn-button state="danger" v-if="!askRemove" :disabled="!curCanRemove" @click="$emit('remove-ask')">{{ DEVICE_TEXT.remove }}</asn-button></template>
              <asn-button state="danger" class="dv-revoke" v-if="revocable && !askRevoke" :disabled="revokeBusy" @click="$emit('revoke-ask')">{{ ADD_TEXT.revoke }}</asn-button>
            </template>
          </div>
          <asn-note v-if="renameLocked">{{ renameLocked }}</asn-note>
          <asn-note v-if="!dev.self && !dev.cloudOnly && !curCanRemove">{{ ACTION_TEXT.removeOnline }}</asn-note>
          <asn-confirm v-if="revocable && askRevoke" danger :text="ADD_TEXT.revokeConfirm(dev.identity.title)" :yes="ADD_TEXT.revoke" :no="ADD_TEXT.cancel" :busy="revokeBusy" @yes="$emit('revoke-yes')" @no="$emit('revoke-no')"></asn-confirm>
          <asn-status v-if="revocable && revokeNote" :kind="revokeKind" :text="revokeNote"></asn-status>
          <asn-confirm v-if="askRemove" danger :text="DEVICE_TEXT.confirmRemove(dev.identity.title) + (revocable ? ADD_TEXT.removeKeeps : '')" :yes="DEVICE_TEXT.removeYes" :yes-off="!curCanRemove" :no="DEVICE_TEXT.cancel" @yes="$emit('remove-yes')" @no="$emit('remove-no')"></asn-confirm>
          <asn-status kind="fail" v-if="error" :text="error"></asn-status>
        </div>
      </div>
    </section>
    <section class="m-dv-node" :class="{ off: !dev.online }" v-else role="region" :aria-label="dev.label">
      <div class="dv-dev-h" v-if="head">
        <asn-button class="dv-back" :aria-label="DEVICE_TEXT.back" :title="DEVICE_TEXT.back" @click="$emit('back')">{{ DEVICE_TEXT.backMark }}</asn-button>
        <asn-page-head :head="head"></asn-page-head>
      </div>
      <slot name="block"><slot name="before"></slot></slot>
      <asn-device-tabs v-if="authShown || extraTabs || usageTab" :pane="current" :auth="authShown" :usage="usageTab" @pick="pick"><slot name="tabs"></slot></asn-device-tabs>
      <slot name="tasks"></slot>
      <slot name="usage" v-if="current === 'usage'"></slot>
      <asn-device-auth v-if="current === 'auth'" :dev="dev"><template #auth-side="p"><slot name="auth-side" v-bind="p"></slot></template><template #auth-row="p"><slot name="auth-row" v-bind="p"></slot></template><template #auth-new="p"><slot name="auth-new" v-bind="p"></slot></template><template #auth-more="p"><slot name="auth-more" v-bind="p"></slot></template></asn-device-auth>
      <div class="m-dv-info" v-else-if="current === 'info'">
        <asn-status kind="fail" v-if="renameFail && !renaming" :text="renameFail"></asn-status>
        <device-identity :identity="dev.identity" :mark="{ platform: dev.platform, cloud: dev.cloud, kind: dev.kindLabel || dev.kind }" :first-seen-ms="!dev.self && known ? known.firstSeenMs : 0" :note="dev.reportNote ? dev.reportNote.text : ''" :kind="dev.reportNote ? dev.reportNote.kind : 'ok'"></device-identity>
        <div v-if="asnShown">
          <h4 class="m-dv-sech">{{ DEVICE_DETAIL_TEXT.asn }}</h4>
          <div class="m-card">
            <div class="m-dv-devrow">
              <span class="m-dv-devname">
                <b v-if="dev.asnVersion">{{ dev.asnVersion }}</b><small class="m-fine" v-else-if="!(asnUpdate && asnUpdate.busy)">{{ IDENTITY_TEXT.noVersion }}</small><small class="m-fine" v-if="dev.asnVersion && dev.cloudKind">{{ dev.cloudKind }}</small>
                <span class="m-dv-btns" v-if="asnUpdate && asnUpdate.line"><asn-status :kind="asnUpdate.err ? 'fail' : asnUpdate.busy ? 'busy' : 'empty'" :role="asnUpdate.err ? 'alert' : 'status'" :text="asnUpdate.line"></asn-status><asn-help v-if="asnUpdate.help" :key="dev.key" :text="asnUpdate.help" :label="asnUpdate.helpLabel"></asn-help></span>
                <small class="m-fine" v-if="asnUpdate && asnUpdate.hint">{{ asnUpdate.hint }}</small>
              </span>
              <asn-button level="primary" fixed v-if="asnUpdate && asnUpdate.button" :state="asnUpdate.button.state" :disabled="asnUpdate.button.disabled" @click="$emit('asn-update')">{{ asnUpdate.button.label }}</asn-button>
            </div>
          </div>
        </div>
        <div class="m-group" v-if="buddiesShown">
          <h4 class="m-dv-sech">{{ DEVICE_DETAIL_TEXT.buddies(dev.buddies.length) }}</h4>
          <ul v-if="dev.buddies.length"><li v-for="c in shownBuddies" :key="c.id"><slot name="buddy" :friend="c"><asn-device-buddy :friend="c" :src="avatarOf ? avatarOf(c) : ''" @open="id => $emit('buddy', id)"></asn-device-buddy></slot></li></ul>
          <div class="m-card" v-else><small class="m-fine">{{ DEVICE_DETAIL_TEXT.noBuddy }}</small></div>
          <div class="m-dv-btns" v-if="dev.buddies.length > BUDDIES_SHOWN"><button class="m-dv-refresh" type="button" :aria-expanded="allShown ? 'true' : 'false'" @click="allShown = !allShown">{{ allShown ? DEVICE_DETAIL_TEXT.fewer : DEVICE_DETAIL_TEXT.allBuddies(dev.buddies.length) }}</button></div>
        </div>
        <div v-if="fingerShown">
          <h4 class="m-dv-sech">{{ DEVICE_DETAIL_TEXT.fingerprint }}</h4>
          <slot name="fp" v-if="known"></slot>
          <asn-status kind="fail" v-else :text="knownError"></asn-status>
        </div>
        <asn-status kind="fail" v-if="note" :text="note"></asn-status>
        <slot name="after"></slot>
        <template v-if="knownSt"><asn-device-desk :dev="dev" :known="known" :device-fp="deviceFp" :known-st="knownSt" :quota="quota" :quota-text="quotaText" :accounts="accounts" v-model:mm-open-model="mmOpen" v-model:mm-email-model="mmEmail" v-model:mm-key-model="mmKey" @act="act" @mm-add="$emit('mm-add')"></asn-device-desk></template>
        <div>
          <form class="m-known-edit" v-if="renaming" @submit.prevent="$emit('rename-save')">
            <input ref="renameBox" class="m-input" type="text" :maxlength="NAME_MAX" autocomplete="off" v-model="renameText" :aria-label="renameTexts.label" />
            <small class="m-fine">{{ renameTexts.hint }}</small>
            <asn-status kind="fail" v-if="nameHint" :text="nameHint"></asn-status>
            <asn-status kind="fail" v-else-if="renameFail" :text="renameFail"></asn-status>
            <asn-status kind="fail" v-if="nameErr" :text="nameErr"></asn-status>
            <span class="m-dv-btns"><asn-button :disabled="nameBusy" @click="$emit('rename-cancel')">{{ renameTexts.cancel }}</asn-button><asn-button level="primary" type="submit" :disabled="nameBusy || !!dnBad">{{ renameTexts.save }}</asn-button></span>
          </form>
          <div class="m-dv-btns m-dv-actions" v-else>
            <button class="m-dv-refresh" type="button" :disabled="nameBusy || !!renameLocked" @click="$emit('rename-start')">{{ ACTION_TEXT.rename }}</button>
            <button type="button" class="m-dv-refresh" v-if="curCanShowBack" @click="$emit('show-back')">{{ DEVICE_TEXT.showBack }}</button>
            <template v-if="!dev.cloudOnly"><button type="button" class="m-dv-refresh m-dv-danger" v-if="!dev.self" :disabled="!curCanRemove" @click="$emit('remove-ask')">{{ DEVICE_TEXT.remove }}</button></template>
            <asn-button state="danger" class="dv-revoke" v-if="revocable && !askRevoke" :disabled="revokeBusy" @click="$emit('revoke-ask')">{{ ADD_TEXT.revoke }}</asn-button>
            <asn-help v-if="!dev.self && !dev.cloudOnly && !curCanRemove" :key="dev.key" :text="ACTION_TEXT.removeAfterOffline"></asn-help>
          </div>
          <asn-note v-if="renameLocked">{{ renameLocked }}</asn-note>
          <asn-confirm v-if="askRemove" danger :text="DEVICE_TEXT.confirmRemove(dev.identity.title) + (revocable ? ADD_TEXT.removeKeeps : '')" :yes="DEVICE_TEXT.removeYes" :yes-off="!curCanRemove" :no="DEVICE_TEXT.cancel" @yes="$emit('remove-yes')" @no="$emit('remove-no')"></asn-confirm>
          <asn-confirm v-if="revocable && askRevoke" danger :text="ADD_TEXT.revokeConfirm(dev.identity.title)" :yes="ADD_TEXT.revoke" :no="ADD_TEXT.cancel" :busy="revokeBusy" @yes="$emit('revoke-yes')" @no="$emit('revoke-no')"></asn-confirm>
          <asn-status v-if="revocable && revokeNote" :kind="revokeKind" :text="revokeNote"></asn-status>
          <asn-status kind="fail" v-if="error && !(fingerShown && !known && error === knownError)" :text="error"></asn-status>
        </div>
      </div>
    </section>`,
}

// 「換新電腦」取代卡片共用元件 AsnDeviceReplace（#1763 C7b-1，規格 U9）：電腦設定（lib/settings/settings-panel.mjs 的 devices 頁）與手機設定（m.html 的設備頁）都用這一個。
// 和 AsnDeviceDetail 放在同一個檔：兩個元件用到的舊提示 class（m-err 等）搬家時只多一個新檔，符合 #2457 的搬家規則（同一個 class 最多多出一個新檔）。
// 新設備第一次連上時問「是不是取代舊的」：卡片的資料整理與操作流程只有一份，在 lib/device/device-replace.mjs（樞紐／m.js 的 replaceFlow），這裡只畫、只把「選了誰、按了什麼」原封往外送。
// 殼接到事件後做的事一行都沒動：電腦＝act('replace-pick'｜'replace-keep'｜'replace-do')，手機＝replacePick／replaceKeep／replaceDo。
// 電腦與手機的差異只在版面（platform-attrs 的 layout）：split＝電腦、stack＝手機；兩種版面的 class、順序、字都跟搬家前逐字相同，沒有新增或刪除 CSS。
// 多根元件（每張卡一個 section，後面接兩行提示），不多包一層，所以版面不受影響。
export const DEVICE_REPLACE_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnDeviceReplace = {
  name: 'AsnDeviceReplace',
  components: { AsnButton, AsnStatus },
  props: {
    cards: { type: Array, default: () => [] },
    state: { type: Object, default: () => ({ busy: '', note: '', error: '' }) },
    layout: { type: String, default: 'split' },
  },
  emits: ['pick', 'keep', 'replace'],
  setup(props) {
    return { stack: useStack(props), REPLACE_TEXT }
  },
  template: `<template v-if="!stack">
      <section class="dv-replace" v-for="c in cards" :key="c.id" :data-replace="c.id" role="region" :aria-label="c.title">
        <h3 class="dv-replace-h">{{ c.title }}</h3>
        <p class="dv-replace-p">{{ c.intro }}</p>
        <ul class="dv-replace-list">
          <li v-for="o in c.candidates" :key="o.id"><label class="dv-replace-opt"><input type="radio" :name="'rp-' + c.id" :value="o.id" :checked="c.sel === o.id" :disabled="Boolean(state.busy)" :aria-label="REPLACE_TEXT.candidateAria(o.label)" @change="$emit('pick', c.id, o.id)"><span class="dv-replace-tx"><b>{{ o.label }}</b><small>{{ o.line }}</small></span></label></li>
        </ul>
        <p class="dv-replace-fine">{{ c.explain }}</p>
        <div class="dv-replace-btns">
          <asn-button :disabled="Boolean(state.busy)" @click="$emit('keep', c.id)">{{ c.keepLabel }}</asn-button>
          <asn-button level="primary" :disabled="Boolean(state.busy)" @click="$emit('replace', c.id, c.sel)">{{ state.busy === c.id ? REPLACE_TEXT.busy : c.replaceLabel }}</asn-button>
        </div>
      </section>
      <asn-status v-if="state.note" kind="ok" :text="state.note"></asn-status>
      <asn-status v-if="state.error" kind="fail" :text="state.error"></asn-status>
    </template>
    <template v-else>
      <section class="m-dv-replace" v-for="c in cards" :key="c.id" :data-replace="c.id" role="region" :aria-label="c.title">
        <h3 class="m-dv-replace-h">{{ c.title }}</h3>
        <p class="m-dv-replace-p">{{ c.intro }}</p>
        <ul class="m-dv-replace-list">
          <li v-for="o in c.candidates" :key="o.id"><label class="m-dv-replace-opt"><input type="radio" :name="'rp-' + c.id" :value="o.id" :checked="c.sel === o.id" :disabled="Boolean(state.busy)" :aria-label="REPLACE_TEXT.candidateAria(o.label)" @change="$emit('pick', c.id, o.id)"><span class="m-dv-replace-tx"><b>{{ o.label }}</b><small class="m-fine">{{ o.line }}</small></span></label></li>
        </ul>
        <p class="m-fine m-dv-replace-fine">{{ c.explain }}</p>
        <div class="m-dv-replace-btns">
          <asn-button :disabled="Boolean(state.busy)" @click="$emit('keep', c.id)">{{ c.keepLabel }}</asn-button>
          <asn-button level="primary" :disabled="Boolean(state.busy)" @click="$emit('replace', c.id, c.sel)">{{ state.busy === c.id ? REPLACE_TEXT.busy : c.replaceLabel }}</asn-button>
        </div>
      </section>
      <asn-status v-if="state.note" kind="ok" :text="state.note"></asn-status>
      <asn-status v-if="state.error" kind="fail" :text="state.error"></asn-status>
    </template>`,
}
