import { followPageLang } from '../../lib/settings/lang-pref.mjs'
import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { AsnStatus } from '../../lib/core/ui-kit.mjs'
import { AsnLoginShell } from '../../parts/login-shell.mjs'
import { OnboardCard } from '../../lib/onboard/onboard-card.mjs'
import { ConnectStep } from '../../lib/launch/connect-tools.mjs'
import { ONBOARD_STORE, TEXT, markOnboarded, planOnboarding } from '../../lib/onboard/onboard.mjs'
import { RESIZE_DIRS, authApi, claudeModApi, ctl, invoke, linkApi, makeAgentSetupApi, resizeFrom, shellApi, store } from '../../lib/core/tauri.mjs'
import { caps, initShellFrame as initFrame, isPhone } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'
import { onboardErrorText } from '../../lib/notice/plain-errors.mjs'
import { setDeviceNameOnboard } from '../../lib/device/device-rename.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
// 這個視窗的 [ASN] 記錄也寫進 ui.log（#2106 ⑥），行裡帶視窗名
installUiLog({ source: 'onboard' })
followPageLang()

const { createApp, ref } = Vue
const { piLocal: piLocalApi } = transportsFor(caps).desktopOnly ?? {}
await initFrame()
const info = await shellApi.startupInfo()
document.title = `Agent Sync Network Messenger (${info.version})`
const flag = store(ONBOARD_STORE)
const plan = await planOnboarding({ store: flag, status: authApi.status, accountInfo: authApi.accountInfo, startup: info })
if (plan.steps.length === 0) location.replace('../list/list.html')

const app = createApp({
  setup() {
    const steps = ref(plan.steps), failed = ref(''), connect = ref(false)
    const api = {
      setAccountName: name => authApi.setAccountName(name),
      setDeviceName: name => (name === info.window_name ? Promise.resolve() : setDeviceNameOnboard(invoke, flag, { node: info.node, name, base: info.window_name, phone: isPhone })),   // 和設備頁同一條：改後台的名字，本機視窗名由 Rust 跟上；連不上就先存本機、連上後補送
    }
    // 第 3 步「連接你的 AI 工具」（#343）：名字都填好之後才出現；只有新用戶會走到這裡（舊用戶 plan.steps 是空的，直接進名單）
    const connectApi = {
      piSetupStatus: () => piLocalApi.piSetupStatus(),
      piInstall: () => piLocalApi.piSetupInstall(),
      modInstall: () => claudeModApi.check(),
      piLogin: () => makeAgentSetupApi().cliLogin('pi'),
      openLink: url => linkApi.openLink(url),
    }
    const finish = async () => {
      try { await markOnboarded(flag); location.replace('../list/list.html') } catch (e) { steps.value = []; connect.value = false; failed.value = onboardErrorText(e) }
    }
    const named = () => { if (piLocalApi) connect.value = true; else return finish() }
    return { isPhone, TEXT, RESIZE_DIRS,resizeFrom, ctl, steps, failed, connect, connectApi, deviceDefault: info.window_name, api, named, finish, quit: () => shellApi.quitApp() }
  },
})
app.component('asn-login-shell', AsnLoginShell)
app.component('onboard-card', OnboardCard)
app.component('connect-step', ConnectStep)
app.component('asn-status', AsnStatus)
app.mount('#app')
blockContextMenu(document)
