import { followPageLang } from '../../lib/settings/lang-pref.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../../lib/core/ui-kit.mjs'
import { AsnLoginShell } from '../../parts/login-shell.mjs'
import { LAST_USED_LABEL, bindNext, PROVIDERS, SKIP_LABEL, STILL_RUNNING_NOTE, canStart, errorText, phaseText, showSkip } from '../../lib/account/login.mjs'
import { clearRosterCache } from '../../lib/account/roster-cache.mjs'
import { RESIZE_DIRS, authApi, createWindowHub, ctl, mobileStateApi, resizeFrom, shellApi } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { afterBind } from '../../lib/mobile/mobile.mjs'
import { androidBridge } from '../../shells/android-bridge.mjs'
import { watchInvite } from '../../lib/notice/notice-events.mjs'
import { INVITE_HELD_TEXT, createInviteHold } from '../../lib/rooms/invite-hold.mjs'
import { initShellFrame as initFrame, isPhone } from '../../shells/current-shell.mjs'
installUiLog({ source: 'login' })
followPageLang()

const { createApp, ref, computed, reactive } = Vue
await initFrame()
const info = await shellApi.startupInfo()
document.title = `Agent Sync Network Messenger (${info.version})`

const app = createApp({
  setup() {
    const phase = ref('idle'), provider = ref(''), error = ref('')
    const note = computed(() => phaseText(phase.value, provider.value, isPhone ? 'phone' : ''))
    const deviceNote = () => (isPhone ? t('login_page.note_phone') : t('login_page.note_computer'))
    const canSkip = !isPhone && info.can_skip_login === true
    // 上次登入的方式與頭像（Rust 端讀 last-login.json；沒登入過就是空）：頭像放進大框、那顆按鈕標「上次使用」
    const lastProvider = info.last_login?.provider || ''
    const lastAvatar = info.last_login?.avatar || ''
    // 登入完成後自動處理金鑰：沒有金鑰＝建節點（Rust 端稍後自動重新啟動）；有金鑰＝綁到帳號，不管成功與否都進名單
    const finish = async () => {
      phase.value = 'setting'
      try {
        const out = await authApi.bind()
        const next = bindNext(out)
        if (next.action === 'restart-needed') { error.value = next.text; phase.value = 'restart'; return }
        if (next.action === 'wait' && isPhone) {
          const bridge = androidBridge(window), plan = afterBind(out, bridge)
          if (plan.action === 'relaunch') bridge.relaunch()
          else { error.value = plan.text; phase.value = 'restart' }
          return
        }
        if (next.action === 'enter' && !info.shot) location.replace('../list/list.html')
      } catch (e) { error.value = errorText(e); phase.value = 'error' }
    }
    const start = async key => {
      if (!canStart(phase.value)) return
      provider.value = key; error.value = ''; phase.value = 'waiting'
      try { clearRosterCache(); await authApi.login(key) } catch (e) { error.value = errorText(e); phase.value = 'error'; return }
      await finish()
    }
    const skip = async () => {
      if (!showSkip(canSkip, phase.value)) return
      try { await authApi.skip(); if (!info.shot) location.replace('../list/list.html') } catch (e) { error.value = errorText(e); phase.value = 'error' }
    }
    const inviteHold = createInviteHold({ reactive, isMain: () => false, open: () => {}, takePending: () => mobileStateApi.invitePending(), log: m => console.info('[ASN]', m) })
    if (isPhone) {
      const inviteHub = createWindowHub()
      watchInvite(inviteHub, inviteHold.receive)
      void mobileStateApi.invitePeek().then(inviteHold.receive).catch(e => console.info('[ASN] 邀請碼只讀查詢失敗', String(e?.message ?? e)))
    }
    const inviteHeld = computed(() => inviteHold.st.held)
    return { INVITE_HELD_TEXT, inviteHeld, isPhone, t, deviceNote, STILL_RUNNING_NOTE,LAST_USED_LABEL, lastProvider, lastAvatar, PROVIDERS, RESIZE_DIRS, resizeFrom, ctl, phase, error, note, canStart, canSkip, SKIP_LABEL, showSkip, start, skip, finish, cancel: () => authApi.cancel(), quit: () => shellApi.quitApp() }
  },
})
app.component('asn-login-shell', AsnLoginShell)
app.component('asn-button', AsnButton)
app.component('asn-note', AsnNote)
app.component('asn-status', AsnStatus)
const vm = app.mount('#app')
const resumed = !info.can_skip_login && (await authApi.status().catch(() => null))?.signed_in ? vm.finish() : null
blockContextMenu(document)

// --shot：畫面畫好就截圖並結束
if (info.shot) {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r))
  await resumed   // 已登入的情境：等自動建立節點做完再截
  await sleep(700)
  await shellApi.showMain().catch(() => { /* 只有 --shot 截圖才走到這裡；顯示失敗就照樣截，出口已寫進 log */ })
  await sleep(500)
  await shellApi.captureUiReady('login-ready')
  await shellApi.takeShot('login')
  await shellApi.quitApp()
}
