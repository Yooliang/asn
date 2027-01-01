import { authApi } from '../../lib/core/tauri.mjs'
import { caps } from '../../shells/current-shell.mjs'
import { transportsFor } from '../../shells/transports.mjs'

const picked = transportsFor(caps)
export const { partnerOps: opsApi, launch: launchApi, models: modelsApi, site: siteApi, accountAuth: accountAuthApi, photo: photoApi, peerVerify: peerVerifyApi } = picked
export const { launchSetup: launchSetupApi, localTerm: localTermApi, partnerNotice: partnerNoticeApi, piLocal: piLocalApi, deskAsk: deskAskApi, taskManager: taskManagerApi, accountSwitch: accountSwitchApi, chatBar: chatBarApi } = picked.desktopOnly ?? {}
export const { remoteSetup: remoteSetupApi } = picked.phoneOnly ?? {}
export const { relay: doingApi } = picked
export const { accounts: accountsApi, accountPhone: accountPhoneApi } = picked
export const { knownDevices: knownDevicesApi } = picked
export const opDialogApi = chatBarApi ?? { ...opsApi, ...launchApi }
export const phoneBarApi = picked.kind === 'phone' ? Object.freeze({ ...opDialogApi, ...modelsApi, authStatus: () => authApi.status() }) : null
export const phoneUsageApi = picked.kind !== 'desktop' ? { partnerUsageSince: body => opsApi.partnerUsageSince(body) } : null
export const narrowPeerVerifyApi = picked.kind === 'phone' ? peerVerifyApi : null
