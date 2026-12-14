// 電腦名單頁的「管理夥伴」「啟動夥伴」、「本機型號清單」與「版本紀錄」傳輸（#3185 4-2、4-3）：依能力表經 transportsFor 取，名單頁各檔不再自己認 relay_partner_*／relay_launch*。
// 手機那邊對應的是 android_partner_*／android_launch*，方法名與形狀相同，在 shells/transports.mjs 一起挑。
import { caps } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'

const picked = transportsFor(caps)
export const { partnerOps: opsApi, launch: launchApi, models: modelsApi, site: siteApi, accountAuth: accountAuthApi } = picked
export const { launchSetup: launchSetupApi, localTerm: localTermApi, partnerNotice: partnerNoticeApi, piLocal: piLocalApi, deskAsk: deskAskApi, partnerConsole: partnerConsoleApi, taskManager: taskManagerApi, accountSwitch: accountSwitchApi, chatBar: chatBarApi } = picked.desktopOnly ?? {}
export const opDialogApi = chatBarApi ?? { ...opsApi, ...launchApi }
export const phoneUsageApi = picked.kind === 'phone' ? { partnerUsageSince: body => opsApi.partnerUsageSince(body) } : null
