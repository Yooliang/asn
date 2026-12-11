// 依能力挑傳輸（#3185，總單 #3179 階段 4 的第一張）：畫面與 core 不直接認平台，入口拿自己的能力表呼叫 transportsFor(caps)，取回該用的傳輸。
// 這張只收三組：relay（給 AsnCore 的名單／收信／寄信）、remoteView（看別台電腦上夥伴的畫面）、remoteInput（在別台打字）。
// 其他傳輸（夥伴管理、照片、帳號切換…）還是各入口自己接，後續一組一組搬進來（見 docs/唯一出口.md 該列的「還沒收斂的副本」）。
// 不求通用：只有 desktop（電腦本機）、phone（手機）兩種，web（網頁）只預留位置，要選到時丟白話錯誤、不假裝能用。
// 這裡是唯一認得「電腦那份」與「手機那份」兩邊實作的地方（shells/ 本來就是唯一可以看平台的地方）；加一種傳輸只改這個檔。
import { desktopAccountAuthApi, mobileAccountAuthApi, mobileLaunchApi, mobileModelsApi, mobileOpsApi, mobileRelayApi, mobileRoomApi, remoteInputApi, remoteViewApi, roomApi, siteApi, transport as desktopRelay } from '../lib/core/tauri.mjs'
import { mobileRemoteInputApi, mobileRemoteViewApi } from '../lib/mobile/mobile-remote-view.mjs'

/** 每一組傳輸最少要有的方法（兩種傳輸都必須有；電腦那份另有只在電腦才有的方法，不在這裡）。名稱照 AsnCore 與聊天窗現在呼叫的樣子 */
export const TRANSPORT_METHODS = Object.freeze({
  relay: ['list', 'inbox', 'ack', 'send', 'history', 'sentStatus', 'readSync', 'avatar', 'partnerAvatar', 'setAvatar', 'sendAttachment'],
  remoteView: ['available', 'start', 'pause', 'stop'],
  remoteInput: ['start', 'send', 'pause', 'stop'],
  partnerOps: ['partnerOp', 'partnerOps', 'partnerArchive', 'partnerUsageSince'],   // 管理夥伴（#3185 4-2）：電腦送 relay_partner_*、手機送 android_partner_*
  launch: ['launch', 'launchers'],   // 啟動夥伴：電腦送 relay_launch*、手機送 android_launch*
  models: ['agentModels'],   // 本機各家 CLI 的型號清單（#3185 4-3）：電腦送 agent_models、手機沒有本機探測，回 { models: null } 不送指令
  site: ['siteReleases'],   // 版本紀錄（#3185 4-5b）：兩邊都送 site_releases
  rooms: ['rooms', 'read', 'post', 'attach'],
  accountAuth: ['supported', 'nodeState', 'nodeKey', 'pairClear', 'deviceRequest', 'deviceFetch', 'deviceCancel', 'remoteStatus', 'remoteRequest', 'secretPending', 'secretReply'],
})

export const DESKTOP_ONLY_METHODS = Object.freeze({
  launchSetup: ['cliDetect', 'cliStatus', 'cliInstall', 'launchPrefsGet', 'launchPrefsSet', 'launchCwdCandidates', 'launchCwdBrowse', 'launchCwdRemove', 'partnerLaunchLocal'],
  localTerm: ['termAnswer', 'termSend', 'termRead', 'termStop', 'termAdopt', 'termAdoptCandidates', 'termAdoptUnlock', 'termList', 'termStatus', 'termEnvNotice'],
  partnerNotice: ['partnerNotices', 'partnerPermissionPrompt', 'partnerPermissionChoose', 'partnerPermissionAnswer', 'autoResumeStatus', 'partnerNoticesActive'],
  piLocal: ['piSetupStatus', 'piSetupInstall', 'piSetupRemove', 'piModels', 'piProviders'],
  deskAsk: ['partnerAskOffer', 'partnerAskChoose'],
  partnerConsole: ['partnerConsoleQuery', 'partnerConsoleSet'],
  taskManager: ['taskManagerList', 'termStop', 'taskManagerRestartAsn', 'taskManagerRestartMux', 'compactHandoffRequest', 'partnerOp', 'partnerOps'],
  accountSwitch: ['accountSwitch'],
  chatBar: ['partnerConsoleQuery', 'partnerConsoleSet', 'subagentsQuery', 'tasksQuery', 'modelSwitchQuery', 'modelSwitchRun', 'partnerRepo', 'partnerUsageSince', 'partnerOp', 'partnerOps', 'partnerArchive', 'authStatus', 'launchers', 'agentModels', 'piModels', 'selfWindowRegister', 'selfWindowDefault'],
})

/**
 * 各種傳輸的實作。手機看別台的畫面與打字，發起之前要先過本人確認（生物辨識，mobile-remote-view.mjs），這是兩邊唯一刻意的差別，
 * 方法名與送出的指令一致。web 先留空：階段 6（#1751）才補。
 */
export const DEFAULT_IMPLS = Object.freeze({
  desktop: Object.freeze({ relay: desktopRelay, remoteView: remoteViewApi, remoteInput: remoteInputApi, partnerOps: desktopRelay, launch: desktopRelay, models: desktopRelay, site: siteApi, rooms: roomApi, accountAuth: desktopAccountAuthApi, desktopOnly:Object.freeze({ launchSetup: desktopRelay, localTerm: desktopRelay, partnerNotice: desktopRelay, piLocal: desktopRelay, deskAsk: desktopRelay, partnerConsole: desktopRelay, taskManager: desktopRelay, accountSwitch: desktopRelay, chatBar: desktopRelay }) }),
  phone: Object.freeze({ relay: mobileRelayApi, remoteView: mobileRemoteViewApi, remoteInput: mobileRemoteInputApi, partnerOps: mobileOpsApi, launch: mobileLaunchApi, models: mobileModelsApi, site: siteApi, rooms: mobileRoomApi, accountAuth: mobileAccountAuthApi }),
  web: null,
})

/** 這張能力表要用哪一種傳輸：有電腦視窗＝desktop；有本人確認用的生物辨識（只有手機外殼）＝phone；都沒有＝web */
export function transportKindOf(caps) {
  if (caps?.desktopWindow === true) return 'desktop'
  if (caps?.biometric === true) return 'phone'
  return 'web'
}

/** 回缺少的方法，格式「組名.方法名」；全齊回空陣列 */
export function missingMethods(set) {
  const out = []
  for (const [group, names] of Object.entries(TRANSPORT_METHODS)) for (const n of names) if (typeof set?.[group]?.[n] !== 'function') out.push(`${group}.${n}`)
  return out
}

/** 依能力挑傳輸：回 { kind, relay, remoteView, remoteInput, partnerOps, launch, models, site }。impls 只給測試換假的 */
export function transportsFor(caps, impls = DEFAULT_IMPLS) {
  const kind = transportKindOf(caps)
  const set = impls[kind]
  if (!set) throw new Error(`這個平台（${kind}）的傳輸還沒做，現在只有電腦與手機`)
  const miss = missingMethods(set)
  if (kind === 'desktop') miss.push(...missingDesktopOnly(set))
  if (miss.length) throw new Error(`${kind} 傳輸缺少方法：${miss.join('、')}`)
  return { kind, relay: set.relay, remoteView: set.remoteView, remoteInput: set.remoteInput, partnerOps: set.partnerOps, launch: set.launch, models: set.models, site: set.site, rooms: set.rooms, accountAuth: set.accountAuth, desktopOnly: kind === 'desktop' ? set.desktopOnly : null }
}

export function missingDesktopOnly(set) {
  const out = []
  for (const [group, names] of Object.entries(DESKTOP_ONLY_METHODS)) for (const n of names) if (typeof set?.desktopOnly?.[group]?.[n] !== 'function') out.push(`desktopOnly.${group}.${n}`)
  return out
}
