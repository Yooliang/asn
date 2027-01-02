import { switchableVendors } from '../lib/account/switch-vendors.mjs'
import { acctRowRun } from '../lib/mobile/mobile-acct.mjs'
import { createDeviceLedger } from '../lib/link/ledger-device.mjs'
import { createLedgerGate } from '../lib/link/ledger-gate.mjs'
import { withLedger } from '../lib/link/ledger-rooms.mjs'
import { withTalkLedger } from '../lib/link/ledger-talks.mjs'
import { deskRoomApi, desktopAccountAuthApi, desktopExtras, mailTransport, makeAccountsApi, mobileAccountApi, PHONE_ACCOUNT_CMDS, mobileAccountAuthApi, mobileLaunchApi, mobileModelsApi, mobileOpsApi, mobilePhotoApi, mobileRoomApi, mobileSetupApi, photoApi, relayApi, remoteInputApi, remoteViewApi, roomApi, siteApi } from '../lib/core/tauri.mjs'
import { mobileRemoteInputApi, mobileRemoteViewApi } from '../lib/mobile/mobile-remote-view.mjs'
import { androidBridge } from './android-bridge.mjs'
import { webUnsupportedError } from '../lib/web/web-errors.mjs'
import { createWebLedger } from '../lib/web/web-ledger.mjs'
import { createPhonePhotoApi } from '../pages/list/phone-photo.mjs'
import { deskKnownDevices, knownPeers, makeDeskPeerVerify, phoneKnownDevices } from '../lib/mobile/mobile-known-peers.mjs'

export const TRANSPORT_METHODS = Object.freeze({
  relay: ['list', 'inbox', 'ack', 'send', 'history', 'sentStatus', 'readSync', 'avatar', 'partnerAvatar', 'doingWatch', 'setAvatar', 'sendAttachment', 'rooms', 'pair'],
  remoteView: ['available', 'start', 'pause', 'stop'],
  remoteInput: ['start', 'send', 'pause', 'stop'],
  partnerOps: ['partnerOp', 'partnerOps', 'partnerArchive', 'partnerUsageSince', 'partnerNote'],
  launch: ['launch', 'launchers', 'launchCancel'],
  models: ['agentModels'],
  site: ['siteReleases', 'updateFeed'],
  rooms: ['rooms', 'read', 'post', 'attach'],
  accountAuth: ['supported', 'nodeState', 'nodeKey', 'pairClear', 'deviceRequest', 'deviceFetch', 'deviceCancel', 'remoteStatus', 'remoteRequest', 'secretPending', 'secretReply'],
  photo: ['fetch', 'save', 'reveal', 'savedState'],
  peerVerify: ['challenge', 'pick'],
  knownDevices: ['list', 'forget', 'restore', 'ownFingerprint', 'errorText'],
  accounts: ['roster', 'remoteList', 'remoteAsk', 'remoteRequest', 'remoteStatus'],
})

export const DESKTOP_ONLY_METHODS = Object.freeze({
  launchSetup: ['cliDetect', 'cliStatus', 'cliInstall', 'launchPrefsGet', 'launchPrefsSet', 'launchCwdCandidates', 'launchCwdBrowse', 'launchCwdRemove', 'launchCwdAdd', 'partnerLaunchLocal'],
  localTerm: ['termAnswer', 'termSend', 'termRead', 'termStop', 'termAdopt', 'termAdoptCandidates', 'termAdoptUnlock', 'termList', 'termStatus', 'termEnvNotice'],
  partnerNotice: ['partnerNotices', 'autoResumeStatus', 'partnerNoticesActive', 'missedModels'],
  piLocal: ['piSetupStatus', 'piSetupInstall', 'piSetupRemove', 'piModels', 'piProviders'],
  deskAsk: ['partnerAskOffer', 'partnerAskChoose'],
  taskManager: ['taskManagerList', 'termStop', 'taskManagerRestartAsn', 'taskManagerRestartMux', 'compactHandoffRequest', 'partnerOp', 'partnerOps', 'claudeTakeoverQuery', 'claudeTakeoverRun'],
  accountSwitch: ['accountSwitch'],
  chatBar: ['subagentsQuery', 'partnerDoing', 'tasksQuery', 'modelSwitchQuery', 'modelSwitchRun', 'claudeTakeoverQuery', 'claudeTakeoverRun', 'partnerRepo', 'partnerCommandsLocal', 'partnerUsageSince', 'partnerNote', 'partnerOp', 'partnerOps', 'partnerArchive', 'authStatus', 'launchers', 'agentModels', 'piModels', 'selfWindowRegister', 'selfWindowDefault'],
})

const unsupportedGroup = names => Object.freeze(Object.fromEntries(names.map(name => [name, async () => { throw webUnsupportedError() }])))
const unsupportedSet = Object.freeze({
  accountAuth: Object.freeze({ ...unsupportedGroup(TRANSPORT_METHODS.accountAuth), supported: () => false }),
  photo: Object.freeze({ ...unsupportedGroup(TRANSPORT_METHODS.photo), fetch: photoApi.fetch, save: photoApi.save }),
  peerVerify: unsupportedGroup(TRANSPORT_METHODS.peerVerify),
  knownDevices: Object.freeze({ ...unsupportedGroup(TRANSPORT_METHODS.knownDevices), errorText: deskKnownDevices.errorText }),
})

export const PHONE_ONLY_METHODS = Object.freeze({
  remoteSetup: ['remoteStatus', 'remoteRequest', 'deviceRequest', 'deviceFetch', 'deviceCancel'],
})

export const ACCOUNT_PHONE_METHODS = Object.freeze(['run', 'switchVendors'])
const phoneAccounts = makeAccountsApi(undefined, PHONE_ACCOUNT_CMDS)
const accountPhone = Object.freeze({ run: acctRowRun(mobileAccountApi), switchVendors: switchableVendors })

export const DEFAULT_IMPLS = Object.freeze({
  desktop: Object.freeze({ relay: mailTransport, remoteView: remoteViewApi, remoteInput: remoteInputApi, partnerOps: desktopExtras, launch: desktopExtras, models: desktopExtras, site: siteApi, rooms: deskRoomApi, ledger: createDeviceLedger, accountAuth: desktopAccountAuthApi, photo: photoApi, peerVerify: makeDeskPeerVerify(), knownDevices: deskKnownDevices, accounts: makeAccountsApi(), desktopOnly:Object.freeze({ launchSetup: desktopExtras, localTerm: desktopExtras, partnerNotice: desktopExtras, piLocal: desktopExtras, deskAsk: desktopExtras, taskManager: desktopExtras, accountSwitch: desktopExtras, chatBar: desktopExtras }) }),
  phone: Object.freeze({ relay: relayApi, remoteView: mobileRemoteViewApi, remoteInput: mobileRemoteInputApi, partnerOps: mobileOpsApi, launch: mobileLaunchApi, models: mobileModelsApi, site: siteApi, rooms: mobileRoomApi, ledger: createDeviceLedger, accountAuth: mobileAccountAuthApi, photo: createPhonePhotoApi({ phone: mobilePhotoApi, bridge: androidBridge(globalThis), log: m => console.info('[ASN]', m) }), peerVerify: knownPeers, knownDevices: phoneKnownDevices, accounts: phoneAccounts, accountPhone, phoneOnly: Object.freeze({ remoteSetup: mobileSetupApi }) }),
  web: Object.freeze({ relay: relayApi, site: siteApi, rooms: roomApi, ledger: createWebLedger, ...unsupportedSet, remoteView: remoteViewApi, remoteInput: remoteInputApi, launch: mobileLaunchApi, partnerOps: mobileOpsApi, models: mobileModelsApi, accounts: Object.freeze({ ...phoneAccounts, ...unsupportedGroup(['roster']) }), accountPhone }),
})

export function transportKindOf(caps) {
  if (caps?.desktopWindow === true) return 'desktop'
  if (caps?.biometric === true) return 'phone'
  return 'web'
}

export function missingMethods(set) {
  const out = []
  for (const [group, names] of Object.entries(TRANSPORT_METHODS)) for (const n of names) if (typeof set?.[group]?.[n] !== 'function') out.push(`${group}.${n}`)
  return out
}

export function transportsFor(caps, impls = DEFAULT_IMPLS) {
  const kind = transportKindOf(caps)
  const set = impls[kind]
  if (!set) throw new Error(`這個平台（${kind}）的傳輸還沒做`)
  const miss = missingMethods(set)
  if (kind === 'desktop') miss.push(...missingDesktopOnly(set))
  if (kind === 'phone') miss.push(...missingPhoneOnly(set))
  if (kind !== 'desktop') miss.push(...missingAccountPhone(set))
  if (miss.length) throw new Error(`${kind} 傳輸缺少方法：${miss.join('、')}`)
  const gate = set.ledger ? createLedgerGate({ ledger: set.ledger() }) : null
  return { kind, relay: gate ? withTalkLedger(set.relay, gate) : set.relay, remoteView: set.remoteView, remoteInput: set.remoteInput, partnerOps: set.partnerOps, launch: set.launch, models: set.models, site: set.site, rooms: gate ? withLedger(set.rooms, gate) : set.rooms, forgetLedger: gate?.forget ?? (() => {}), accountAuth: set.accountAuth, photo: set.photo, peerVerify: set.peerVerify, knownDevices: set.knownDevices, accounts: set.accounts, accountPhone: kind === 'desktop' ? null : set.accountPhone, desktopOnly: kind === 'desktop' ? set.desktopOnly : null, phoneOnly: kind === 'phone' ? set.phoneOnly : null }
}

export function missingDesktopOnly(set) {
  const out = []
  for (const [group, names] of Object.entries(DESKTOP_ONLY_METHODS)) for (const n of names) if (typeof set?.desktopOnly?.[group]?.[n] !== 'function') out.push(`desktopOnly.${group}.${n}`)
  return out
}

export function missingPhoneOnly(set) {
  const out = []
  for (const [group, names] of Object.entries(PHONE_ONLY_METHODS)) for (const n of names) if (typeof set?.phoneOnly?.[group]?.[n] !== 'function') out.push(`phoneOnly.${group}.${n}`)
  return out
}

export function missingAccountPhone(set) {
  return ACCOUNT_PHONE_METHODS.filter(n => typeof set?.accountPhone?.[n] !== 'function').map(n => `accountPhone.${n}`)
}
