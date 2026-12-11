// 「設備詳情」共用元件 AsnDeviceDetail（#1763 C7b-1，規格 U9 後半）：電腦設定（lib/settings/settings-panel.mjs 的 devices 頁）與手機設定（m.html 的設備與帳號頁）都用這一個。
// 只負責畫與發事件：不碰 Tauri、不存任何東西。改名、永久移除、顯示回來、額度讀取器、允許切換帳號、允許替手機登入的邏輯一行都沒動，仍在各殼：
//   電腦＝lib/settings/settings-panel.mjs 的 renameStart／renameSave／renameCancel、removeNow、addMinimax、act('device-show'｜'quota-*'｜'acct-allow-switch'｜'known-login-ok')；
//   手機＝m.js 的 devRenameStart／devRenameSave／devRenameCancel、acctShowBack、acctAskRemove、pressDevUpdate。
// 電腦與手機的差異只由版面決定（platform-attrs 的 layout，不新增能力名稱）：split＝電腦（細部頁的標頭、身份卡、額度讀取器、連線安全、信任、改名／隱藏／移除各一張卡），
//   stack＝手機（#2983 重整：平台、ASN、夥伴、指紋、改名／顯示回來／移除，接在同一塊「m-dv-info」裡）。手機的頁面標頭是整個「設備與帳號」頁共用的（列表、確認、進度都用同一條），不屬於詳情，仍在殼裡。
// 這一張只搬非資安的部分；屬於 C7b-2、仍在殼裡的東西用插槽留位置（插槽原位展開，不多包一層）：
//   電腦＝「before」插槽（被擋下的提示與重新接受、「工作管理員／詳情」分頁鈕、工作管理員內容）；
//   手機＝「block」（被擋下的提示與重新接受）、「buddy」（一位夥伴的那一列，列的畫法和點下去做什麼在殼裡）、「fp」（指紋列、確認這支手機）、「after」（Claude 登入失效列、新電腦引導卡、安裝與登入的確認／進度）。
// 沿用原本的 class。輸入框的值用 v-model（更新事件 update:*），checkbox 沿用原本的 :checked 寫法。
import { AsnButton, AsnActions, AsnConfirm, AsnHelp } from '../lib/core/ui-kit.mjs'
import { DeviceIdentity, IDENTITY_TEXT } from '../lib/device/device-identity.mjs'
import { TEXT as KNOWN } from '../lib/device/known-peers.mjs'
import { ACTION_TEXT, DETAIL_BUDDIES_SHOWN, DEVICE_DETAIL_TEXT, DEVICE_TEXT, canRemoveRow, canShowBackRow } from '../lib/device/device-order.mjs'
import { NAME_MAX, deviceNameError } from '../lib/device/device-known.mjs'
import { REPLACE_TEXT } from '../lib/device/device-replace.mjs'
import { useStack } from './layout.mjs'
import { AsnDeviceAuth, AsnDeviceTabs, showsAuth } from './device-auth.mjs'

export const DEVICE_DETAIL_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnDeviceDetail = {
  name: 'AsnDeviceDetail',
  components: { AsnButton, AsnActions, AsnConfirm, AsnHelp, DeviceIdentity, AsnDeviceAuth, AsnDeviceTabs },
  props: {
    dev: { type: Object, required: true },                                     // 這台設備（device-state 算出來的一列：key、label、identity、self、online、hidden、phone、kind、reportNote…；手機另有 platform、cloud、asnVersion、buddies，見 mobile-acct.mjs 的 acctDeviceTree）
    layout: { type: String, default: 'split' },                                // split＝電腦、stack＝手機（填別的值一律當 split）
    known: { type: Object, default: null },                                    // 這台認得的紀錄（殼算：joinKnown 的 byNode；電腦的信任與連線安全、手機的指紋區與第一次見到用）
    deviceFp: { type: String, default: '' },                                   // 電腦：指紋（本機看自己的、別台看認得的；沒有就不畫那一列）
    knownSt: { type: Object, default: null },                                  // 電腦：st.known（busy、error、renameError）
    quota: { type: Object, default: null },                                    // 電腦：st.quotaReaders（額度讀取器；只有這台電腦才畫）
    quotaText: { type: Object, default: () => ({}) },                          // 電腦：額度讀取器的字（lib/account/quota-readers.mjs 的 QUOTA_TEXT，殼傳進來，元件不自己 import 後台）
    accounts: { type: Object, default: null },                                 // 電腦：st.accounts（允許別台設備替這台切換帳號）
    guided: { type: Boolean, default: false },                                 // 手機：新電腦引導卡正在顯示
    asnUpdate: { type: Object, default: null },                                // 手機：版本下面那一行與「更新」鈕（殼算，見 pages/m/use-device-update.mjs）；null＝只寫版本
    pane: { type: String, default: '' },
    askRemove: { type: Boolean, default: false },                              // 電腦：永久移除的二次確認正在顯示
    renaming: { type: Boolean, default: false },                               // 改名輸入框正在顯示
    nameModel: { type: String, default: '' },                                  // 改名輸入框的字（v-model:name-model）
    nameHint: { type: String, default: '' },                                   // 名字不合規則的提示（電腦 renameErr、手機 dnHint）
    renameFail: { type: String, default: '' },                                 // 電腦：改名失敗（st.known.renameError，顯示在身份卡）
    nameErr: { type: String, default: '' },                                    // 手機：改名失敗（dn.err，顯示在輸入框下）
    nameBusy: { type: Boolean, default: false },                               // 手機：改名處理中（dn.busy）
    renameTexts: { type: Object, default: () => ({}) },                        // 手機：改名那一塊的字 { label、hint、save、cancel }（殼傳 mobile-known-peers 的 TEXT，元件不自己 import 手機專用的檔）
    error: { type: String, default: '' },                                      // 殼的錯誤（電腦 st.known.error、手機 kp.error）
    knownError: { type: String, default: '' },                                 // 手機：認得的電腦清單讀不到的原因（kp.listError）
    note: { type: String, default: '' },                                       // 手機：顯示給這台自己的提示（vp.note，殼只在 vp.noteOwn 時才傳）
    mmOpenModel: { type: Boolean, default: false },                            // 電腦：「加入帳號」按下去才展開輸入欄（v-model:mm-open-model）
    mmEmailModel: { type: String, default: '' },                               // 電腦：MiniMax 信箱輸入（v-model:mm-email-model）
    mmKeyModel: { type: String, default: '' },                                 // 電腦：MiniMax 金鑰輸入（v-model:mm-key-model）；送出就清空，不進設定頁快照
  },
  emits: ['back', 'act', 'pane', 'rename-start', 'rename-save', 'rename-cancel', 'show-back', 'remove-ask', 'remove-yes', 'remove-no', 'mm-add', 'asn-update', 'update:nameModel', 'update:mmOpenModel', 'update:mmEmailModel', 'update:mmKeyModel'],
  setup(props, { emit }) {
    const { computed, ref, watch } = globalThis.Vue
    const stack = useStack(props)
    const act = (op, value) => emit('act', op, value)
    const renameText = computed({ get: () => props.nameModel, set: v => emit('update:nameModel', v) })
    const mmOpen = computed({ get: () => props.mmOpenModel, set: v => emit('update:mmOpenModel', v) })
    const mmEmail = computed({ get: () => props.mmEmailModel, set: v => emit('update:mmEmailModel', v) })
    const mmKey = computed({ get: () => props.mmKeyModel, set: v => emit('update:mmKeyModel', v) })
    const QUOTA_TEXT = computed(() => props.quotaText)
    const curCanRemove = computed(() => canRemoveRow(props.dev))
    const curCanShowBack = computed(() => canShowBackRow(props.dev))
    const dnBad = computed(() => deviceNameError(props.nameModel))
    // 手機版面的三個區段要不要畫（#2983）：雲端沒有 ASN 與指紋；在線但沒回報版本照樣畫、寫「沒有紀錄」（讀不到不整塊消失）
    const asnShown = computed(() => props.dev.cloud !== true)
    const buddiesShown = computed(() => Boolean(props.dev.buddies) && !(props.guided && !props.dev.buddies.length))   // 引導卡已經講了沒有夥伴就不再講一次
    const fingerShown = computed(() => !props.dev.self && props.dev.cloud !== true && Boolean(props.known || props.knownError))   // 讀不到也照樣畫、原因寫在原位（#3009）
    const allShown = ref(false)
    const picked = ref('info')
    const authShown = computed(() => showsAuth(props.dev))
    const current = computed(() => props.pane || (picked.value === 'auth' && authShown.value ? 'auth' : 'info'))
    const pick = v => { picked.value = v; emit('pane', v) }
    watch(() => props.dev.key, () => { allShown.value = false; picked.value = 'info' })
    const shownBuddies = computed(() => (allShown.value ? props.dev.buddies ?? [] : (props.dev.buddies ?? []).slice(0, DETAIL_BUDDIES_SHOWN)))
    return { stack, act, renameText, mmOpen, mmEmail, mmKey, QUOTA_TEXT, curCanRemove, curCanShowBack, dnBad, asnShown, buddiesShown, fingerShown, allShown, shownBuddies, authShown, current, pick, BUDDIES_SHOWN: DETAIL_BUDDIES_SHOWN, KNOWN, IDENTITY_TEXT, ACTION_TEXT, DEVICE_DETAIL_TEXT, DEVICE_TEXT, NAME_MAX, deviceNameError }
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
      <asn-device-tabs :pane="current" :auth="authShown" @pick="pick"><slot name="tabs"></slot></asn-device-tabs>
      <slot name="tasks"></slot>
      <asn-device-auth v-if="current === 'auth'" :dev="dev"><template #auth-row="p"><slot name="auth-row" v-bind="p"></slot></template><template #auth-new="p"><slot name="auth-new" v-bind="p"></slot></template></asn-device-auth>
      <div class="dv-cards" v-else-if="current === 'info'">
        <div class="set-card">
          <h3 class="set-h">{{ IDENTITY_TEXT.title }}</h3>
          <small class="pair-warn" v-if="knownSt && renameFail" role="alert">{{ renameFail }}</small>
          <device-identity :identity="dev.identity" :note="dev.reportNote ? dev.reportNote.text : ''" :busy="Boolean(dev.reportNote && dev.reportNote.busy)"></device-identity>
        </div>
        <div class="set-card dv-qread" v-if="dev.self && quota" :aria-label="QUOTA_TEXT.title">
          <h3 class="set-h">{{ QUOTA_TEXT.title }}</h3>
          <ul class="dv-qrows">
            <li class="dv-qrow" data-reader="grok" v-if="quota.grokInstalled">
              <span class="dv-qname"><b>{{ QUOTA_TEXT.grok }}</b><small>{{ QUOTA_TEXT.grokNote }}</small>
                <small class="acct-warn" v-if="quota.grok && quota.status.grok">{{ quota.status.grok }}</small></span>
            </li>
            <li class="dv-qrow" data-reader="gemini">
              <span class="dv-qname"><b>{{ QUOTA_TEXT.agy }}</b>
                <small class="acct-warn" v-if="quota.agy && quota.status.agy">{{ quota.status.agy }}</small></span>
            </li>
            <li class="dv-qrow" data-reader="claude" v-if="quota.extraDirs.length">
              <span class="dv-qname"><b>{{ QUOTA_TEXT.extra }}</b><small>{{ QUOTA_TEXT.extraShort }}{{ QUOTA_TEXT.extraDirs(quota.extraDirs.length) }}</small>
                <template v-if="quota.extra">
                  <small class="acct-warn" v-for="d in quota.extraDirs.filter(x => x.status)" :key="d.name">{{ d.status }}</small>
                  <small v-if="quota.extraRefresh">{{ QUOTA_TEXT.refreshActive }}</small>
                  <!-- 要打開自動換新的確認當下，風險與服務條款要看得到；平常收在「說明」裡 -->
                  <template v-if="quota.confirm === 'refresh'">
                    <small class="acct-warn">{{ QUOTA_TEXT.refreshRisk }}</small>
                    <small class="acct-warn">{{ QUOTA_TEXT.refreshWarn }}</small>
                  </template>
                  <span class="dv-ibtns">
                    <asn-button :disabled="quota.busy" @click="act('quota-refresh', !quota.extraRefresh)">{{ quota.extraRefresh ? QUOTA_TEXT.refreshOff : quota.confirm === 'refresh' ? QUOTA_TEXT.refreshConfirm : QUOTA_TEXT.refreshOn }}</asn-button>
                  </span>
                  <details><summary>{{ QUOTA_TEXT.more }}</summary>
                    <small>{{ QUOTA_TEXT.refreshNote }}</small>
                    <small>{{ QUOTA_TEXT.refreshRisk }}</small>
                    <small>{{ QUOTA_TEXT.refreshWarn }}</small>
                    <small>{{ QUOTA_TEXT.refreshStopped }}</small>
                  </details>
                </template></span>
            </li>
            <li class="dv-qrow" data-reader="minimax">
              <span class="dv-qname"><b>{{ QUOTA_TEXT.minimax }}</b>
                <small v-if="!quota.minimaxSupported">{{ QUOTA_TEXT.minimaxUnsupported }}</small>
                <template v-else>
                  <small>{{ QUOTA_TEXT.minimaxNote }}</small>
                  <small v-if="quota.minimax.length">{{ QUOTA_TEXT.minimaxCount(quota.minimax.length) }}</small>
                </template></span>
              <asn-button class="dv-qbtn" v-if="quota.minimaxSupported && quota.minimax.length < 2 && !mmOpen" :disabled="quota.busy" @click="mmOpen = true">{{ QUOTA_TEXT.minimaxOpen }}</asn-button>
            </li>
          </ul>
          <template v-if="quota.minimaxSupported">
            <ul class="dv-accts" v-if="quota.minimax.length">
              <li class="dv-acct" v-for="m in quota.minimax" :key="m.email">
                <span class="dv-mail">{{ m.email }}</span>
                <span class="dv-side"><asn-button state="danger" :disabled="quota.busy" @click="act('quota-mm-remove', m.email)">{{ quota.confirm === 'minimax\\n' + m.email ? QUOTA_TEXT.minimaxConfirmRemove : QUOTA_TEXT.minimaxRemove }}</asn-button></span>
                <small class="dv-why acct-warn" v-if="!m.hasKey">{{ QUOTA_TEXT.minimaxNoKey }}</small>
                <small class="dv-why acct-warn" v-else-if="m.status">{{ m.status }}</small>
              </li>
            </ul>
            <form class="dv-mm" v-if="mmOpen && quota.minimax.length < 2" @submit.prevent="$emit('mm-add')">
              <input type="email" autocomplete="off" :placeholder="QUOTA_TEXT.minimaxEmail" :aria-label="QUOTA_TEXT.minimaxEmail" v-model="mmEmail" />
              <input type="password" autocomplete="off" :placeholder="QUOTA_TEXT.minimaxKey" :aria-label="QUOTA_TEXT.minimaxKey" v-model="mmKey" />
              <asn-button type="submit" :disabled="quota.busy">{{ QUOTA_TEXT.minimaxAdd }}</asn-button>
            </form>
          </template>
          <small role="status" v-if="quota.msg">{{ quota.msg }}</small>
        </div>
        <div class="set-card dv-safety" v-if="deviceFp || (dev.self && accounts)">
          <h3 class="set-h">連線安全</h3>
          <dl class="dv-kv" v-if="deviceFp">
            <dt>{{ KNOWN.fingerprint }}</dt>
            <dd><code class="pair-fp" :aria-label="KNOWN.fingerprint">{{ deviceFp }}</code></dd>
            <template v-if="known && known.firstSeen"><dt>第一次連線</dt><dd>{{ known.firstSeen }}</dd></template>
          </dl>
          <template v-if="dev.self && accounts">
            <label class="chk"><input type="checkbox" :checked="accounts.allowSwitch" @change="act('acct-allow-switch', $event.target.checked)" /><span>允許別台設備替這台切換帳號</span></label>
            <small>勾了之後，手機或別台設備可以替這台切換 Claude 帳號。</small>
            <small class="pair-warn" v-if="accounts.msg" role="status">{{ accounts.msg }}</small>
          </template>
        </div>
        <div class="set-card" v-if="known && (dev.phone || known.loginOk)">
          <h3 class="set-h">信任</h3>
          <template v-if="dev.phone || known.loginOk">
            <label class="chk"><input type="checkbox" :checked="known.loginOk" :disabled="knownSt.busy" @change="act('known-login-ok', { node: known.id, on: $event.target.checked }); $event.target.checked = known.loginOk" :aria-label="KNOWN.loginOk" /><span>{{ KNOWN.loginOk }}</span></label>
            <small v-if="known.loginOk" class="pair-warn">{{ KNOWN.loginOkWarn }}</small>
          </template>
        </div>
        <div class="set-card dvid-actions">
          <h3 class="set-h">{{ ACTION_TEXT.title }}</h3>
          <form class="dv-rename" v-if="renaming" @submit.prevent="$emit('rename-save')">
            <input type="text" :maxlength="NAME_MAX" autocomplete="off" v-model="renameText" aria-label="這台設備的名字" />
            <small>所有設備都會顯示這個名字</small>
            <small class="pair-warn" v-if="nameHint" role="alert">{{ nameHint }}</small>
            <asn-actions class="dv-card-act"><asn-button @click="$emit('rename-cancel')">取消</asn-button><asn-button level="primary" type="submit" :disabled="!!deviceNameError(renameText) || (knownSt && knownSt.busy)">儲存</asn-button></asn-actions>
          </form>
          <div class="dv-card-act" v-else>
            <asn-button @click="$emit('rename-start')">{{ ACTION_TEXT.rename }}</asn-button>
            <template v-if="!dev.self">
              <asn-button v-if="curCanShowBack && !askRemove" @click="$emit('show-back')">{{ DEVICE_TEXT.showBack }}</asn-button>
              <asn-button state="danger" v-if="!askRemove" :disabled="!curCanRemove" @click="$emit('remove-ask')">{{ DEVICE_TEXT.remove }}</asn-button>
            </template>
          </div>
          <small class="dvid-why" v-if="!dev.self && !curCanRemove">{{ ACTION_TEXT.removeOnline }}</small>
          <asn-confirm v-if="askRemove" danger :text="DEVICE_TEXT.confirmRemove(dev.identity.title)" :yes="DEVICE_TEXT.removeYes" :no="DEVICE_TEXT.cancel" @yes="$emit('remove-yes')" @no="$emit('remove-no')"></asn-confirm>
          <p class="pair-warn" v-if="error" role="alert">{{ error }}</p>
        </div>
      </div>
    </section>
    <section class="m-dv-node" v-else role="region" :aria-label="dev.label">
      <slot name="block"></slot>
      <asn-device-tabs v-if="authShown" :pane="current" auth @pick="pick"></asn-device-tabs>
      <asn-device-auth v-if="current === 'auth'" :dev="dev"><template #auth-row="p"><slot name="auth-row" v-bind="p"></slot></template><template #auth-new="p"><slot name="auth-new" v-bind="p"></slot></template></asn-device-auth>
      <div class="m-dv-info" v-else>
        <device-identity :identity="dev.identity" :mark="{ platform: dev.platform, cloud: dev.cloud, kind: dev.kindLabel || dev.kind }" :first-seen-ms="!dev.self && known ? known.firstSeenMs : 0" :note="dev.reportNote ? dev.reportNote.text : ''" :busy="Boolean(dev.reportNote && dev.reportNote.busy)"></device-identity>
        <div v-if="asnShown">
          <h4 class="m-dv-sech">{{ DEVICE_DETAIL_TEXT.asn }}</h4>
          <div class="m-card">
            <div class="m-dv-devrow">
              <span class="m-dv-devname">
                <b v-if="dev.asnVersion">{{ dev.asnVersion }}</b><small class="m-fine" v-else-if="!(asnUpdate && asnUpdate.busy)">{{ dev.online ? IDENTITY_TEXT.noRecord : DEVICE_DETAIL_TEXT.asnOffline }}</small>
                <span class="m-dv-btns" v-if="asnUpdate && asnUpdate.line"><small :class="asnUpdate.err ? 'm-err' : 'm-fine'" :role="asnUpdate.err ? 'alert' : 'status'"><span class="asn-spin" aria-hidden="true" v-if="asnUpdate.busy"></span> {{ asnUpdate.line }}</small><asn-help v-if="asnUpdate.help" :key="dev.key" :text="asnUpdate.help" :label="asnUpdate.helpLabel"></asn-help></span>
                <small class="m-fine" v-if="asnUpdate && asnUpdate.hint">{{ asnUpdate.hint }}</small>
              </span>
              <asn-button level="primary" fixed v-if="asnUpdate && asnUpdate.button" :state="asnUpdate.button.state" :disabled="asnUpdate.button.disabled" @click="$emit('asn-update')">{{ asnUpdate.button.label }}</asn-button>
            </div>
          </div>
        </div>
        <div class="m-group" v-if="buddiesShown">
          <h4 class="m-dv-sech">{{ DEVICE_DETAIL_TEXT.buddies(dev.buddies.length) }}</h4>
          <ul v-if="dev.buddies.length"><li v-for="c in shownBuddies" :key="c.id"><slot name="buddy" :friend="c"></slot></li></ul>
          <div class="m-card" v-else><small class="m-fine">{{ DEVICE_DETAIL_TEXT.noBuddy }}</small></div>
          <div class="m-dv-btns" v-if="dev.buddies.length > BUDDIES_SHOWN"><button class="m-dv-refresh" type="button" :aria-expanded="allShown ? 'true' : 'false'" @click="allShown = !allShown">{{ allShown ? DEVICE_DETAIL_TEXT.fewer : DEVICE_DETAIL_TEXT.allBuddies(dev.buddies.length) }}</button></div>
        </div>
        <div v-if="fingerShown">
          <h4 class="m-dv-sech">{{ DEVICE_DETAIL_TEXT.fingerprint }}</h4>
          <slot name="fp" v-if="known"></slot>
          <p class="m-err" v-else role="alert">{{ knownError }}</p>
        </div>
        <p class="m-err" v-if="note" role="alert">{{ note }}</p>
        <slot name="after"></slot>
        <div data-toast-anchor="foot">
          <form class="m-known-edit" v-if="renaming" @submit.prevent="$emit('rename-save')">
            <input class="m-input" type="text" :maxlength="NAME_MAX" autocomplete="off" v-model="renameText" :aria-label="renameTexts.label" />
            <small class="m-fine">{{ renameTexts.hint }}</small>
            <small class="m-err" v-if="nameHint" role="alert">{{ nameHint }}</small>
            <small class="m-err" v-if="nameErr" role="alert">{{ nameErr }}</small>
            <span class="m-dv-btns"><button class="m-btn" type="submit" :disabled="nameBusy || !!dnBad">{{ renameTexts.save }}</button><button class="m-btn" type="button" :disabled="nameBusy" @click="$emit('rename-cancel')">{{ renameTexts.cancel }}</button></span>
          </form>
          <div class="m-dv-btns m-dv-actions" v-else>
            <button class="m-dv-refresh" type="button" :disabled="nameBusy" @click="$emit('rename-start')">{{ ACTION_TEXT.rename }}</button>
            <button type="button" class="m-dv-refresh" v-if="curCanShowBack" @click="$emit('show-back')">{{ DEVICE_TEXT.showBack }}</button>
            <button type="button" class="m-dv-refresh m-dv-danger" v-if="!dev.self" :disabled="!curCanRemove" @click="$emit('remove-ask')">{{ DEVICE_TEXT.remove }}</button>
            <asn-help v-if="!dev.self && !curCanRemove" :key="dev.key" :text="ACTION_TEXT.removeAfterOffline"></asn-help>
          </div>
          <p class="m-err" v-if="error && !(fingerShown && !known && error === knownError)" role="alert">{{ error }}</p>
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
  components: { AsnButton },
  props: {
    cards: { type: Array, default: () => [] },                                 // 要畫的卡（lib/device/device-replace.mjs 的 replaceCardsView 算出來的）
    state: { type: Object, default: () => ({ busy: '', note: '', error: '' }) }, // 流程狀態（busy＝處理中的那張卡 id、note、error）
    layout: { type: String, default: 'split' },                                // split＝電腦、stack＝手機（填別的值一律當 split）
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
      <p class="dv-replace-note" role="status" v-if="state.note">{{ state.note }}</p>
      <p class="dv-replace-err" role="alert" v-if="state.error">{{ state.error }}</p>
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
          <button type="button" class="m-btn" :disabled="Boolean(state.busy)" @click="$emit('keep', c.id)">{{ c.keepLabel }}</button>
          <button type="button" class="m-btn" :disabled="Boolean(state.busy)" @click="$emit('replace', c.id, c.sel)">{{ state.busy === c.id ? REPLACE_TEXT.busy : c.replaceLabel }}</button>
        </div>
      </section>
      <p class="m-note m-dv-replace-note" role="status" v-if="state.note">{{ state.note }}</p>
      <p class="m-err m-dv-replace-err" role="alert" v-if="state.error">{{ state.error }}</p>
    </template>`,
}
