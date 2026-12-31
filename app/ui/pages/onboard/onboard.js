import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { guardImeKeys } from '../../lib/core/ime-keys.mjs'
import { keepHandlersOnClockBack } from '../../lib/core/clock-back.mjs'
import { AsnButton, AsnStatus } from '../../lib/core/ui-kit.mjs'
import { AsnLoginShell } from '../../parts/login-shell.mjs'
import { OnboardCard } from '../../lib/onboard/onboard-card.mjs'
import { ConnectStep } from '../../lib/launch/connect-tools.mjs'
import { ONBOARD_STORE, TEXT, markOnboarded, onboardFinish, planOnboarding } from '../../lib/onboard/onboard.mjs'
import { RESIZE_DIRS, authApi, claudeModApi, ctl, invoke, linkApi, makeAgentSetupApi, resizeFrom, shellApi, store } from '../../lib/core/tauri.mjs'
import { caps, initShellFrame as initFrame, isPhone } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'
import { onboardErrorText } from '../../lib/notice/plain-errors.mjs'
import { setDeviceNameOnboard } from '../../lib/device/device-rename.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
// 這個視窗的 [ASN] 記錄也寫進 ui.log（#2106 ⑥），行裡帶視窗名
installUiLog({ source: 'onboard' })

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
    const steps = plan.steps, connect = ref(false)
    const { failed, saving, finish } = onboardFinish({ ref, save: () => markOnboarded(flag), leave: () => location.replace('../list/list.html'), errorText: onboardErrorText })
    const api = {
      setAccountName: name => authApi.setAccountName(name),
      setDeviceName: name => (name === info.window_name ? Promise.resolve() : setDeviceNameOnboard(invoke, flag, { node: info.node, name, base: info.window_name, phone: isPhone })),
    }
    const connectApi = {
      piSetupStatus: () => piLocalApi.piSetupStatus(),
      piInstall: () => piLocalApi.piSetupInstall(),
      modInstall: () => claudeModApi.check(),
      piLogin: () => makeAgentSetupApi().cliLogin('pi'),
      openLink: url => linkApi.openLink(url),
    }
    const named = () => { if (piLocalApi) connect.value = true; else return finish() }
    return { isPhone, TEXT, RESIZE_DIRS,resizeFrom, ctl, steps, failed, saving, connect, connectApi, deviceDefault: info.window_name, api, named, finish, quit: () => shellApi.quitApp() }
  },
})
app.component('asn-login-shell', AsnLoginShell)
app.component('onboard-card', OnboardCard)
app.component('connect-step', ConnectStep)
app.component('asn-status', AsnStatus)
app.component('asn-button', AsnButton)
app.mount('#app')
blockContextMenu(document)
guardImeKeys(window)
keepHandlersOnClockBack(window)
