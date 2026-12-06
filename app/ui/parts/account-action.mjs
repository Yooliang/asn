// 「帳號動作」共用元件 AsnAccountAction（#1763 C8b，規格 U11）：帳號動作的「確認框」「進度區」，以及手機才有的「登入顯示區」（登入頁按鈕、代碼、剩餘時間），一個元件畫三種樣態。
// 電腦＝設定的帳號頁，設備列底下的「重新登入」確認與進度（lib/settings/settings-panel.mjs 的 #dev-extra 插槽）；
// 手機＝設備細部頁的「安裝並登入」與「替那台登入 Codex」（pages/m/m.html；兩處各放一個，一個管安裝、一個管登入）。
// 只負責畫與發事件：不碰 Tauri、不存任何東西、不引入平台能力表，也不呼叫任何後端。字、要不要出現、按了做什麼，都由殼算好傳進來：
//   電腦＝relogin-flow.mjs 的 DESK_RELOGIN_TEXT、reloginSnap（是哪一台、哪一階段、結果）；手機＝mobile-setup.mjs 的 SETUP_TEXT、mobile-device-login.mjs 的 LOGIN_TEXT、
//   use-account-switch.mjs 的 setupSt／loginSt（setupYes／setupNo／setupClose、loginYes／loginNo／loginClose／loginOpenPage）。
//   登入流程、設定效果紀錄（settings-effects.json）、確認與按住的邏輯一行都沒動。
// 兩種版面的標籤、順序、class、屬性、字都跟搬家前逐字相同：split＝電腦（dv-*）、stack＝手機（m-dv-*）；沿用原本的 class，沒有新增或刪除 CSS。
//   手機的最外層 m-dv-setup 也在元件裡（殼只剩一行元件標籤與「這台才顯示」的條件）；電腦沒有外層，根元素就是確認框或進度區。
// 階段 stage（直接用流程的階段名）：confirm＝確認框；show＝登入顯示區（只有 stack 畫，split 沒有這個樣態）；done＝結束（進度區多一顆關閉鈕，結果用顏色區分）；其他（送出中、等待中）＝進度區。
// 電腦與手機本來就不一樣的地方照舊保留（不是這一張要統一的）：
//   - 鈕的順序：split 是「先不要、確認」（確認為主要鈕）；stack 是「確認、先不要」。split 用 ui-kit 的 asn-button，stack 用手機的 m-btn。
//   - 失敗的提示方式：alertOnFail 為真時，失敗結束的進度區用 role="alert"；stack 另外多一圈紅框、aria-live 改 assertive，split 維持 polite。
//     手機「安裝並登入」要傳 alertOnFail；手機「登入 Codex」本來就不傳（失敗仍是 role="status"、沒有紅框），所以維持不傳。
//   - 確認框的 aria-label 只有 stack 有（等於 title）。
import { AsnButton, AsnActions } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const ACCOUNT_ACTION_LAYOUTS = Object.freeze(['split', 'stack'])

export const AsnAccountAction = {
  name: 'AsnAccountAction',
  components: { AsnButton, AsnActions },
  props: {
    layout: { type: String, default: 'split' },       // split＝電腦、stack＝手機（填別的值一律當 split）
    stage: { type: String, default: 'waiting' },      // confirm｜show（只有 stack）｜done｜其他（進度）
    ok: { type: Boolean, default: false },            // 結束時是不是成功（只有 stage 是 done 才看）
    alertOnFail: { type: Boolean, default: false },   // 失敗結束時要不要用 alert 方式提示（見上面說明）
    title: { type: String, default: '' },             // 確認框的標題；show 樣態是「這是給哪台、哪一家的登入」
    body: { type: String, default: '' },              // 確認框的說明；show 樣態是「怎麼輸入代碼」
    need: { type: String, default: '' },              // 確認框下面的補充（要先做什麼）；沒有就不畫
    yes: { type: String, default: '' },               // 確認鈕的字
    no: { type: String, default: '' },                // 取消鈕的字
    lead: { type: String, default: '' },              // 進度區最上面的一句前導；沒有就不畫
    text: { type: String, default: '' },              // 進度區的主要文字（目前狀態或結果）
    note: { type: String, default: '' },              // 進度區的補充說明（殼組好完整一句傳進來）；沒有就不畫
    close: { type: String, default: '' },             // 結束時關閉鈕的字
    open: { type: String, default: '' },              // show：開啟登入頁鈕的字
    error: { type: String, default: '' },             // show：開不了登入頁的說明；沒有就不畫
    code: { type: String, default: '' },              // show：登入代碼
    left: { type: String, default: '' },              // show：剩餘時間（殼組好完整一句傳進來）
  },
  emits: ['yes', 'no', 'close', 'open'],
  setup(props) {
    const { computed } = globalThis.Vue
    const done = computed(() => props.stage === 'done')
    return { stack: useStack(props), done, fail: computed(() => props.alertOnFail && done.value && !props.ok) }
  },
  template: `<div class="dv-confirm dv-devconfirm" role="alertdialog" v-if="!stack && stage === 'confirm'">
      <b>{{ title }}</b>
      <p>{{ body }}</p>
      <small v-if="need">{{ need }}</small>
      <asn-actions class="dv-ibtns">
        <asn-button @click="$emit('no')">{{ no }}</asn-button>
        <asn-button level="primary" @click="$emit('yes')">{{ yes }}</asn-button>
      </asn-actions>
    </div>
    <div class="dv-prog dv-devconfirm" :role="fail ? 'alert' : 'status'" aria-live="polite" v-else-if="!stack">
      <p v-if="lead">{{ lead }}</p>
      <p>{{ text }}</p>
      <p class="note" v-if="note">{{ note }}</p>
      <span class="dv-ibtns" v-if="done"><asn-button @click="$emit('close')">{{ close }}</asn-button></span>
    </div>
    <div class="m-dv-setup" v-else>
      <div class="m-dv-confirm" role="alertdialog" :aria-label="title" v-if="stage === 'confirm'">
        <b>{{ title }}</b>
        <p>{{ body }}</p>
        <p class="m-fine" v-if="need">{{ need }}</p>
        <div class="m-dv-sbtns"><button type="button" class="m-btn" @click="$emit('yes')">{{ yes }}</button><button type="button" class="m-btn" @click="$emit('no')">{{ no }}</button></div>
      </div>
      <div class="m-dv-login" role="region" :aria-label="title" v-else-if="stage === 'show'">
        <b>{{ title }}</b>
        <button type="button" class="m-btn m-btn-big" @click="$emit('open')">{{ open }}</button>
        <p class="m-err" v-if="error" role="alert">{{ error }}</p>
        <p class="m-fine">{{ body }}</p>
        <p class="m-dv-code" translate="no">{{ code }}</p>
        <p class="m-fine" aria-live="polite">{{ left }}</p>
      </div>
      <div class="m-dv-prog" :class="{ fail }" :role="fail ? 'alert' : 'status'" :aria-live="fail ? 'assertive' : 'polite'" v-else>
        <p class="m-fine" v-if="lead">{{ lead }}</p>
        <b :class="{ ok: done && ok, bad: done && !ok }">{{ text }}</b>
        <p class="m-fine" v-if="note">{{ note }}</p>
        <div class="m-dv-sbtns" v-if="done"><button type="button" class="m-btn" @click="$emit('close')">{{ close }}</button></div>
      </div>
    </div>`,
}
