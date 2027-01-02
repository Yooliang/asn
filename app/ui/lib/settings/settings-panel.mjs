import { canSwitchVendor } from '../account/switch-vendors.mjs'
import { keepListPlace } from './detail-place.mjs'
import { TEXT as KNOWN, groupFp, createForgetConfirm, isBlockedPeer, isForgottenDevice } from '../device/known-peers.mjs'
import { KNOWN_PEER_FAILED_TEXT } from '../notice/plain-errors.mjs'
import { FpMark, deskFpMark, phoneFpMark } from '../device/fp-mark.mjs'
import { AsnDialog } from '../core/dialog.mjs'
import { NAME_MAX, deviceNameError, joinKnown, removedDevices, shortFp } from '../device/device-known.mjs'
import { TEXT as PHONE_KNOWN_TEXT } from '../mobile/mobile-known-peers.mjs'
import { acctHeadView } from '../mobile/mobile-acct.mjs'
import { AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL } from '../voice/voice-prefs.mjs'
import { CLOSE_CHOICES, CLOSE_LABEL } from './prefs.mjs'
import { OtherAccountAutoPanel } from '../account/login-panel.mjs'
import { startCloudPoll } from '../account/cloud-invite.mjs'
import { NoticePrefsPanel } from './notice-panel.mjs'
import { isWeb } from '../../shells/current-shell.mjs'
import { WEB_LOCK_TEXT } from './web-lock.mjs'
import { ADD_TEXT } from '../account/add-device.mjs'
import { AsnAddDevice } from '../../parts/add-device.mjs'
import { cloudDeviceRow } from './wide-device.mjs'
import { modAction, modStatusLine } from './mod-line.mjs'
import { accountLine, INCOMPLETE_LABEL, INCOMPLETE_REASON, loginIncomplete, usableAtText } from '../account/claude-accounts.mjs'
import { catByKey, normalizeCatKey } from './settings-cats.mjs'
import { notInstalledText } from '../launch/tool-status.mjs'
import { ADVANCED_KEY, ADVANCED_TEXT, advancedKey, advancedToolHead, advancedTools, advancedVendorOf } from './advanced.mjs'
import { SECURITY_KEY, SECURITY_TEXT, securityAside, trustedPhones } from './security.mjs'
import { AsnAdvancedSettings } from '../../parts/advanced-settings.mjs'
import { SecurityAccountPanel } from './security-account-panel.mjs'
import { AsnAvatarStylePage } from '../../parts/avatar-style-page.mjs'
import { AVATAR_STYLE_PAGE } from '../avatar/avatar-styles.mjs'
import { USAGE_NOTE } from '../account/usage.mjs'
import { ABOUT_LOG_SHARE, ABOUT_LOG_VIEWER, aboutView } from '../update/about-info.mjs'
import { AsnAboutPanel } from '../../parts/about-panel.mjs'
import { AsnNotifyPanel, notifyItems } from '../../parts/notify-panel.mjs'
import { AsnVoicePanel, voiceItems } from '../../parts/voice-panel.mjs'
import { AsnLookPanel, lookItems } from '../../parts/look-panel.mjs'
import { AsnSelect, AsnSettingRow, AsnSettingSection, AsnText, AsnToggle } from '../../parts/setting-parts.mjs'
import { useLayout } from '../../parts/layout.mjs'
import { LOOK_CUSTOM } from './look-info.mjs'
import { AsnReleaseLog, AsnUpdatePanel, PLAY_ITEMS, reloadOnly, updateItems } from '../../parts/update-panel.mjs'
import { NarrowProfile } from '../roster/narrow-profile.mjs'
import { AsnDeviceList } from '../../parts/device-list.mjs'
import { AsnAccountCard, AsnAccountSwitch, AsnAccountSwitchResult } from '../../parts/account-card.mjs'
import { AsnAccountList } from '../../parts/account-list.mjs'
import { AsnAddPickDrawer } from '../../parts/add-pick-drawer.mjs'
import { AsnQuotaWall } from '../../parts/quota-wall.mjs'
import { AsnAccountViewToggle } from '../../parts/account-view-toggle.mjs'
import { accountViewState, pickAccountView } from '../account/account-view.mjs'
import { accountPartners, quotaWallCells } from '../account/quota-wall.mjs'
import { readOpenVendors, saveOpenVendors } from '../account/account-open.mjs'
import { AsnAccountAction } from '../../parts/account-action.mjs'
import { AsnRemoteCliBox, AsnRemoteLoginRows } from '../../parts/remote-cli.mjs'
import { AsnDeviceDetail, AsnDeviceReplace } from '../../parts/device-detail.mjs'
import { AsnWebSessions } from '../../parts/web-sessions.mjs'
import { AsnWebIdle } from '../../parts/web-idle.mjs'
import { AsnCollabPanel } from '../../parts/collab-panel.mjs'
import { host } from '../core/host.mjs'
import { AsnPeerBlocked, AsnPeerFingerprint, AsnForgetConfirm } from '../../parts/known-peers.mjs'
import { AsnPeerForgotten } from '../../parts/peer-forgotten.mjs'
import { capsDesktop } from '../../shells/caps-desktop.mjs'
import { capsAndroid } from '../../shells/caps-android.mjs'
import { ATTRS_DESKTOP } from '../../shells/platform-attrs.mjs'
import { NO_QUOTA_TEXT } from '../account/account-quota.mjs'
import { REPLACE_TEXT } from '../device/device-replace.mjs'
import { DEVICE_TEXT, canRemoveRow, canShowBackRow, deviceRowLine, visibleRows } from '../device/device-order.mjs'
import { createGripDrag } from '../device/device-grip.mjs'
import { switchRowKey, switchResultOf } from '../account/switch-result.mjs'
import { ROSTER_TEXT, accountCloudSlot, accountDeviceRows, accountLoginLost, loginLostNotices, usedOnText } from '../account/account-roster.mjs'
import { DESK_RELOGIN_TEXT } from '../account/relogin-flow.mjs'
import { localReloginRowOf } from '../account/auth-entry.mjs'
import { installPanelProps } from '../launch/agent-install.mjs'
import { AGENT_INSTALL_UI } from '../core/flags.mjs'
import { useRemoteGuide } from '../device/remote-guide.mjs'
import { QUOTA_TEXT, accountMenuItems, shareConfirmOf, shareKey } from '../account/quota-readers.mjs'
import { TEXT as TM } from '../tasks/task-manager.mjs'
import { TaskTree } from '../tasks/task-tree-view.mjs'
import { TakeoverDialog } from '../partner/takeover.mjs'
import { LAUNCH_MAX_NOTE, clampMaxPerHour } from '../launch/launch-prefs.mjs'
import { clampCompactN, clampCompactQuota, handoffHelp } from './compact-handoff.mjs'
import { createNumberBoxes } from './number-box.mjs'
import { UI_KIT } from '../core/ui-kit.mjs'
import { AsnAuthEntry } from '../../parts/auth-entry.mjs'
import { AsnPiLogins } from '../../parts/pi-logins.mjs'
import { AsnMinimaxAccounts } from '../../parts/minimax-accounts.mjs'
import { TERM_SERVER_MISSING_NOTE, termServerWhyLine, keyProtectionNote, termFetchLine, termServerHelp, termServerStateLine, TERM_FIXED_NOTE, termFixedProblem } from '../term/term-server-setting.mjs'

export const SETTING_OPS = [
  'quota-refresh', 'quota-mm-add', 'quota-mm-remove', 'minimax-name', 'deepseek-key-save', 'deepseek-key-remove', 'deepseek-balance-read', 'quota-share', 'quota-unshare', 'quota-copy', 'quota-close', 'quota-cancel',
  'notify', 'push', 'browser-notify', 'now-playing', 'me-status','me-psm', 'avatar-style', 'skin', 'frame', 'uiScale', 'mode', 'dpMode', 'toolbar', 'bubble', 'tabDim', 'groupDim', 'groupOrder', 'projectOrder', 'sortBy', 'rowLine',
  'voice-save', 'voice-install', 'voice-preview', 'voice-mic-settings', 'acct-allow-switch', 'acct-remove', 'acct-remove-cancel', 'relogin-ask', 'relogin-yes', 'relogin-no', 'relogin-close', 'install-yes', 'install-no', 'install-close', 'install-cancel', 'install-terminal', 'row-switch', 'device-move', 'device-reorder', 'device-show', 'device-remove', 'device-restore', 'roster-refresh',
  'closeTo', 'autostart', 'guard', 'guard-resume', 'open-link', 'open-guide', 'open-update', 'open-setting', 'share-ui-log', 'launch-remote-control', 'bridge-launch', 'bridge-auto-resume', 'bridge-compact', 'bridge-compact-n', 'bridge-compact-quota', 'tm-handover', 'known-forget', 'known-restore', 'known-refresh', 'device-rename', 'device-rename-clear', 'replace-pick', 'replace-do', 'replace-keep', 'replace-clear', 'known-login-ok', 'bridge-term-server', 'bridge-term-fetch-retry', 'bridge-screen-watch', 'bridge-status-nudge', 'bridge-perm-phone', 'bridge-mobile-view', 'bridge-unaddressed', 'bridge-takeover', 'bridge-takeover-yes', 'bridge-takeover-no', 'autoCheck', 'check-update', 'open-play', 'releases-retry', 'usage-refresh', 'launch-max', 'launch-cwd-add', 'launch-cwd-remove', 'launch-cwd-suggest', 'launch-recheck', 'launch-install-ask', 'launch-install-yes', 'launch-install-no', 'pi-setup-ask', 'pi-setup-install', 'pi-setup-cancel', 'pi-setup-remove', 'avatar-remove', 'pi-login', 'pi-logins-read', 'pi-logins-recheck', 'pi-logins-open', 'pi-logins-leave', 'mod-install', 'open-ui-log', 'tm-open', 'tm-close', 'tm-ask', 'tm-cancel', 'tm-confirm', 'tm-wake', 'tm-adopt', 'tm-view', 'tm-restart-ask', 'tm-restart-cancel', 'tm-restart-confirm',
]

export const SettingsPanel = {
  components: { ...UI_KIT, AsnMinimaxAccounts, TakeoverDialog, AsnAvatarStylePage, AsnAboutPanel,AsnNotifyPanel, AsnVoicePanel, AsnLookPanel, AsnUpdatePanel, AsnReleaseLog, NarrowProfile, AsnDeviceList, AsnAccountList, AsnAddPickDrawer, AsnQuotaWall, AsnAccountViewToggle, AsnAccountCard, AsnAccountAction, AsnRemoteCliBox, AsnRemoteLoginRows, AsnDeviceDetail, AsnDeviceReplace, AsnWebSessions, AsnWebIdle, AsnCollabPanel, AsnPeerBlocked, AsnPeerFingerprint, AsnPeerForgotten, AsnForgetConfirm, AsnDialog, OtherAccountAutoPanel, NoticePrefsPanel, AsnAddDevice, FpMark, TaskTree, AsnAdvancedSettings, SecurityAccountPanel, AsnAuthEntry, AsnPiLogins, AsnAccountSwitch, AsnAccountSwitchResult, AsnToggle, AsnSettingSection, AsnSettingRow, AsnSelect, AsnText },
  props: { webLock: { type: Boolean, default: isWeb }, title: { type: String, default: '' }, st: { type: Object, required: true }, catKey: { type: String, required: true }, meAv: { type: String, default: '' }, dev: { type: String, default: '' }, dialogHolds: { type: Object, default: null }, askRemove: { type: Boolean, default: false }, layout: { type: String, default: ATTRS_DESKTOP.layout }, deviceStack: { type: Boolean, default: false }, phone: { type: Boolean, default: false }, caps: { type: Object, default: null }, profileApi: { type: Object, default: null }, accountAuth: { type: Object, default: null }, usageBar: { type: Boolean, default: null }, installUi: { type: Boolean, default: AGENT_INSTALL_UI }, deviceUpdate: { type: Object, default: null }, avatarOf: { type: Function, default: null }, cloudClaim: { type: Object, default: null }, remoteCli: { type: Object, default: null }, screen: { type: Object, default: null }, cloudKey: { type: Function, default: null }, keepKey: { type: Function, default: null }, peerVerify: { type: Object, default: null }, addPick: { type: Object, default: null }, quotaWall: { type: Object, default: null } },
  emits: ['act', 'avatar-file', 'usage-bar', 'dev', 'device-update', 'buddy', 'launch'],
  setup(props, { emit }) {
    const { ref, reactive, toRefs, computed, watch, onMounted, onBeforeUnmount } = globalThis.Vue
    const cat = computed(() => (props.catKey === 'cloud' ? 'devices' : normalizeCatKey(props.catKey)))
    const catIcon = catByKey('devices').icon
    const advVendor = computed(() => advancedVendorOf(cat.value))
    const isAdvanced = computed(() => cat.value === ADVANCED_KEY || advVendor.value !== '')
    const panelLayout = computed(() => (props.layout === 'stack' ? 'stack' : 'split'))
    const advancedLayout = panelLayout
    const picked = ref(props.dev), rootEl = ref(null)
    keepListPlace(picked, () => rootEl.value)
    const askRemove = ref(props.askRemove)
    const allDevs = computed(() => (Array.isArray(props.st.devices) ? props.st.devices : []))
    const add = computed(() => props.cloudClaim?.add ?? null)
    const addSt = computed(() => add.value?.state ?? null)
    const cloudRows = computed(() => (addSt.value?.rows ?? []))
    const revoked = computed(() => new Set(addSt.value?.revoked ?? []))
    const devs = computed(() => {
      const known = new Set(allDevs.value.map(d => d.key))
      const waiting = new Set(cloudRows.value.filter(r => r.state === 'waiting').map(r => r.id))
      const listed = visibleRows(allDevs.value).map(d => (waiting.has(d.key) ? { ...d, waiting: true } : d))
      return [...listed, ...cloudRows.value.filter(r => !known.has(r.id)).map(cloudDeviceRow)].filter(d => !revoked.value.has(d.key))
    })
    const askRevoke = ref(false)
    const revocable = computed(() => Boolean(curDev.value) && cloudRows.value.some(r => r.id === curDev.value.key))
    const bridgeFail = op => ((props.st.bridge?.failAt ?? '') === op ? props.st.bridge?.error || '' : '')
    const revokeNow = async () => {
      const key = curDev.value?.key
      askRevoke.value = false
      if (key && await add.value.revoke(key)) backToList()
    }
    let stopPoll = null
    const stopCloud = () => { stopPoll?.(); stopPoll = null }
    watch(() => cat.value === 'devices' && Boolean(add.value), on => {
      stopCloud()
      if (!on) return
      void add.value.load()
      stopPoll = startCloudPoll({ load: () => add.value.load(), screen: props.screen })
    }, { immediate: true })
    watch(() => cat.value === 'devices', (on, was) => { if (was && !on) add.value?.leave() })
    watch(() => Boolean(addSt.value?.secret), has => props.cloudKey?.(has))
    onBeforeUnmount(() => {
      stopCloud()
      if (cat.value !== 'devices' || !add.value || props.keepKey?.()) return
      add.value.leave()
      props.cloudKey?.(false)
    })
    const openVendors = ref(readOpenVendors())
    const keepOpen = keys => { openVendors.value = keys; saveOpenVendors(keys) }
    const startAdd = (page, from) => { backToList(); add.value.start(page, from) }
    const pairCloud = b => { add.value.start('agent', { bind: b, again: b?.again === true }); act('open-setting', 'devices') }
    const addCloud = vendor => { add.value.start('agent', { vendor }); act('open-setting', 'devices') }
    const addPc = vendor => { startAdd('pc', { vendor }); act('open-setting', 'devices') }
    const addCancel = (bind, vendor) => { if (bind || vendor) act('open-setting', 'accounts') }
    const curDev = computed(() => (picked.value ? devs.value.find(d => d.key === picked.value) ?? null : null))
    const view = ref('info')
    const clearCloudMsg = () => { if (addSt.value) { addSt.value.listMsg = ''; addSt.value.listKind = '' } }
    const clearReplaceNote = () => { if (rp.value.note) act('replace-clear') }
    const openInfo = key => { clearCloudMsg(); clearReplaceNote(); picked.value = key; view.value = 'info'; askRemove.value = false; renaming.value = false }
    const openTasks = key => { picked.value = key; view.value = 'tasks'; askRemove.value = false; renaming.value = false; act('tm-open') }
    const renameFailOf = d => (d && props.st.renameNode === d.key ? props.st.renameError || '' : '')
    const backToList = () => { leaveView(); if (props.st.renameError) act('device-rename-clear'); picked.value = ''; view.value = 'info'; askRemove.value = false; renaming.value = false }
    const leaveView = () => {
      if (view.value === 'tasks') act('tm-close')
      if (renaming.value) act('device-rename-clear')
    }
    const setView = v => {
      if (v === view.value) return
      leaveView()
      askRemove.value = false
      view.value = v
      renaming.value = false
      if (v === 'tasks') act('tm-open')
      if (v === 'usage') act('usage-refresh')
    }
    onBeforeUnmount(() => leaveView())
    watch(() => view.value === 'tasks' && !curDev.value?.self, gone => { if (gone) backToList() })
    const removeNow = () => {
      const k = curDev.value?.key
      if (!k) return
      if (!canRemoveRow(curDev.value)) { console.info('[ASN] 移除設備：這台現在不能移除（在線或已移除），沒有送出', k); return }
      act('device-remove', k)
      backToList()
    }
    watch(() => curDev.value?.key, () => { askRevoke.value = false })
    watch(() => props.dev, key => { if (key === picked.value) return; if (key) openInfo(key); else backToList() })
    watch(picked, key => emit('dev', key))
    const drag = reactive({ key: '', over: '', after: false })
    const { key: dragKey, over: overKey, after: overAfter } = toRefs(drag)
    const { down: gripDown, move: gripMove, up: gripUp, cancel: gripCancel } = createGripDrag({
      drag,
      canStart: key => { const d = devs.value.find(x => x.key === key); return !d?.self && !d?.cloudOnly },
      reorder: (from, target, after) => act('device-reorder', { drag: from, target, after }),
    })
    const gripKey = (key, ev) => { if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { ev.preventDefault(); act('device-move', { node: key, dir: ev.key === 'ArrowUp' ? -1 : 1 }) } }
    const rowLine = d => (d.waiting ? ADD_TEXT.waitingRow : deviceRowLine(d))
    const switchTargets = (vendor, a) => {
      if (!canSwitchVendor(vendor)) return []
      const mail = String(a?.account ?? '').trim().toLowerCase()
      const out = []
      for (const d of allDevs.value) {
        if (d.hidden || d.removed) continue
        const v = (d.vendors ?? []).find(x => x.key === vendor)
        const has = (v?.accounts ?? []).find(x => String(x.email ?? '').trim().toLowerCase() === mail)
        if (!has || has.current || has.incomplete) continue
        if (d.self) {
          if (vendor === 'claude') out.push({ key: d.key, node: d.key, name: d.label, label: '這台', op: 'acct-switch', value: has.email })
          else if ((v.accounts ?? []).length > 1) out.push({ key: d.key, node: d.key, name: d.label, label: '這台', op: vendor === 'codex' ? 'codex-switch' : 'grok-switch', value: has.email })
        } else if (v.switchable) out.push({ key: d.key, node: d.key, name: d.label, label: d.label, op: 'device-switch', value: { node: d.key, email: has.email, vendor } })
      }
      return out
    }
    const act = (op, value) => emit('act', op, value)
    const numBox = createNumberBoxes({
      compactN: { now: () => props.st.bridge.compactN, clamp: clampCompactN, save: n => act('bridge-compact-n', n) },
      compactQuota: { now: () => props.st.bridge.compactQuotaPct, clamp: clampCompactQuota, save: n => act('bridge-compact-quota', n) },
      launchMax: { now: () => props.st.launch.maxPerHour, clamp: clampMaxPerHour, save: n => act('launch-max', n) },
    }, reactive({}))
    const about = computed(() => aboutView({ deviceName: props.st.deviceName }))
    const deviceListLayout = panelLayout
    const peerBlockedLayout = 'split'
    const deviceDetailLayout = panelLayout
    const profileLayout = panelLayout
    const caps = props.caps ?? (props.phone ? capsAndroid : capsDesktop)
    const usageTab = computed(() => !props.phone && Boolean(curDev.value?.self) && caps.claudeLocalLogs === true)
    const updateList = caps.storeUpdate ? PLAY_ITEMS : updateItems(caps), updateLayout = panelLayout, updateReload = reloadOnly(caps)
    const notifyList = computed(() => (props.phone ? notifyItems({ push: caps.push, vibrate: caps.vibrate }) : notifyItems(caps))), notifyLayout = panelLayout
    const notifyValues = computed(() => ({ ...props.st.notify }))
    const notifyToggle = p => act('notify', p)
    const voiceList = voiceItems(caps), voiceLayout = panelLayout
    const lookList = lookItems(caps, props.phone ? LOOK_CUSTOM.mobile : LOOK_CUSTOM.desktop), lookLayout = panelLayout
    const aboutLayout = panelLayout, aboutLogViewer = ABOUT_LOG_VIEWER[props.phone ? 'mobile' : props.webLock ? 'web' : 'desktop'], aboutLogShare = ABOUT_LOG_SHARE[props.phone ? 'mobile' : props.webLock ? 'web' : 'desktop']
    const rowState = computed(() => (props.st.accounts && props.st.accounts.rowSwitch) || {})
    const devRows = (vendor, a) => {
      const prefix = switchRowKey(vendor, a?.account, '')
      const switchingNode = Object.keys(rowState.value).filter(k => k.startsWith(prefix) && rowState.value[k].phase === 'busy').map(k => k.slice(prefix.length))
      const only = props.st.accounts?.switchVendors
      return accountDeviceRows(allDevs.value, vendor, a?.account, a?.usedOn, { ...(only ? { vendors: only } : {}), switchingNode })
    }
    const authSwitchRow = (dev, account) => devRows('claude', { account: account.email }).find(r => r.node === dev.key) ?? null
    const rowResult = (vendor, a, node) => switchResultOf(rowState.value, switchRowKey(vendor, a?.account, node))
    const accountLayout = panelLayout
    const loginLostOf = (vendor, a) => accountLoginLost(devRows(vendor, a))
    const acctView = accountViewState()
    const acctViewBar = computed(() => cat.value === 'accounts' && caps.accountRoster !== false)
    const wallCells = computed(() => quotaWallCells(props.st.myAccounts?.vendors, { loginLostOf }))
    const wallPartners = cell => accountPartners(props.st.myAccounts?.vendors, cell, props.st.devices)
    const cloudSlotOf = (vendor, a) => accountCloudSlot(allDevs.value, vendor, a?.account, a?.usedOn)
    const piAwayOf = dev => {
      const { of, failed } = props.st.piLoginsAway ?? {}
      const seen = dev.self ? null : of?.[dev.key] ?? null
      return failed && !dev.self && !seen?.listed ? { rows: seen?.rows ?? [], failed } : seen
    }
    const loginNotices = computed(() => loginLostNotices(props.st.myAccounts?.vendors ?? [], devRows))
    const reloginHere = node => Boolean(props.st.relogin) && props.st.relogin.target === node && props.st.relogin.stage !== 'idle'
    const askLocalRelogin = p => { if (p.route === 'local') act('relogin-ask', { node: p.node, kind: 'local' }) }
    const reloginAttrs = label => {
      const r = props.st.relogin, local = r.kind === 'local'
      return { layout: accountLayout.value, alertOnFail: true, stage: r.stage, ok: r.ok, title: local ? DESK_RELOGIN_TEXT.localTitle : DESK_RELOGIN_TEXT.remoteTitle(label), body: local ? DESK_RELOGIN_TEXT.localBody : DESK_RELOGIN_TEXT.remoteBody, need: local ? '' : DESK_RELOGIN_TEXT.remoteNeed, yes: local ? DESK_RELOGIN_TEXT.localYes : DESK_RELOGIN_TEXT.remoteYes, no: DESK_RELOGIN_TEXT.no, lead: r.lead, text: r.text, note: r.note, close: DESK_RELOGIN_TEXT.close }
    }
    const busyNow = computed(() => Boolean(props.st.accounts && (props.st.accounts.busy || (props.st.accounts.remote && props.st.accounts.remote.busy))))
    const pickMenu = (vendor, a, key) => {
      if (key === 'share') act('quota-share', { vendor, account: a.account, shared: a.shared })
      else if (key === 'unshare') act('quota-unshare', { vendor, account: a.account })
      else if (key === 'delete') act('acct-remove', a.account)
    }
    const pressShareYes = (vendor, a) => {
      const c = shareConfirmOf(props.st.quotaReaders.confirm, shareKey(vendor, a.account))
      if (c) act(c.op, c.op === 'quota-share' ? { vendor, account: a.account, shared: a.shared } : { vendor, account: a.account })
    }
    const pressDev = (vendor, a, b) => {
      if (b.state === 'relogin') { act('relogin-ask', { node: b.node, kind: b.relogin, account: a.account, label: b.label }); return }
      if (b.state !== 'switch' || busyNow.value) return
      if (!switchTargets(vendor, a).some(x => x.node === b.node)) return
      act('row-switch', { vendor, email: a.account, node: b.node, label: b.label, self: b.self })
    }
    const renaming = ref(false), renameText = ref('')
    const renameErr = computed(() => (renameText.value.trim() === '' ? '' : deviceNameError(renameText.value)))
    const renameStart = () => { renameText.value = curDev.value?.named ? curDev.value.realLabel || curDev.value.label : ''; renaming.value = true; clearCloudMsg(); act('device-rename-clear') }
    const renameCancel = () => { renameText.value = ''; renaming.value = false; clearCloudMsg(); act('device-rename-clear') }
    const renameTexts = { label: PHONE_KNOWN_TEXT.renameLabel, hint: PHONE_KNOWN_TEXT.renameHint, save: PHONE_KNOWN_TEXT.renameSave, cancel: PHONE_KNOWN_TEXT.renameCancel }
    const renameSave = () => {
      const node = curDev.value?.key
      if (!node || deviceNameError(renameText.value)) return
      const name = renameText.value.trim()
      if (props.st.renameError) act('device-rename-clear')
      renameSent = { node, name }
      if (revocable.value) void add.value.rename(node, renameText.value).then(ok => { if (ok === false) renameReopen(node) })
      else act('device-rename', { node, name })
      renaming.value = false; renameText.value = ''; view.value = 'info'
    }
    let renameSent = null
    const renameReopen = node => {
      if (renaming.value || renameSent?.node !== node || curDev.value?.key !== node || view.value !== 'info') return
      renameText.value = renameSent.name; renaming.value = true
    }
    watch(() => renameFailOf(curDev.value), text => { if (text) renameReopen(curDev.value.key) })
    const rp = computed(() => props.st.replace || { cards: [], busy: '', error: '', note: '' })
    const peers = computed(() => (props.st.known && Array.isArray(props.st.known.peers) ? props.st.known.peers : []).map(p => ({ ...p, id: p.node })))
    const joined = computed(() => joinKnown(allDevs.value, peers.value))
    const removed = computed(() => removedDevices(allDevs.value, peers.value))
    const curKnown = computed(() => (curDev.value ? joined.value.byNode[curDev.value.key] ?? null : null))
    const curBlocked = computed(() => isBlockedPeer(curKnown.value))
    const curForgotten = computed(() => isForgottenDevice(curDev.value, curKnown.value, props.st.known?.forgotten))
    const phoneKnown = computed(() => (props.peerVerify && curDev.value && !curDev.value.self ? props.peerVerify.knownOf(curDev.value.key) : null))
    const knownReadError = computed(() => {
      const why = props.peerVerify ? props.peerVerify.kp.listError : props.st.known?.listError || ''
      return why === KNOWN_PEER_FAILED_TEXT ? KNOWN.listUnreadable : why
    })
    const retryKnown = () => (props.peerVerify ? props.peerVerify.loadKnown() : act('known-refresh'))
    const forgetFailLine = computed(() => {
      const fail = props.st.known?.forgetFail
      const row = fail && removed.value.items.find(r => r.peer?.id === fail.node)
      if (!row) return ''
      return fail.why === KNOWN_PEER_FAILED_TEXT ? KNOWN.forgetFailed(row.label) : fail.why
    })
    const blockedKey = key => isBlockedPeer(joined.value.byNode[key])
    const deskRowFp = d => (d.phone && !d.self ? deskFpMark(joined.value.byNode[d.key], joined.value.byNode[d.key] && shortFp(joined.value.byNode[d.key].fingerprint)) : !d.self && props.peerVerify ? phoneFpMark(props.peerVerify.knownOf(d.key)) : null)
    const deskRowBlocked = d => blockedKey(d.key)
    const phones = computed(() => trustedPhones(allDevs.value, joined.value.byNode))
    const deviceFp = computed(() => (curDev.value?.self && props.st.known && props.st.known.ownFp ? groupFp(props.st.known.ownFp) : curKnown.value ? groupFp(curKnown.value.fingerprint) : ''))
    const detailLayout = computed(() => (panelLayout.value === 'stack' || props.deviceStack ? 'stack' : 'split'))
    const deviceHead = computed(() => (curDev.value && detailLayout.value === 'stack' && panelLayout.value !== 'stack' ? acctHeadView('devices', curDev.value, DEVICE_TEXT.hiddenTag) : null))
    const deskFp = computed(() => (detailLayout.value === 'stack' && !curDev.value?.self ? '' : deviceFp.value))
    // 忘記前先確認：誤按會讓那台下次連線要重新確認指紋
    const forgetBox = ref(null)
    const forget = createForgetConfirm({ box: forgetBox, forget: id => act('known-forget', id) })
    const mmEmail = ref('')
    const mmKey = ref('')
    const mmOpen = ref(false)
    const mmSent = ref(null)
    const clearMinimax = () => { mmKey.value = ''; mmEmail.value = ''; mmOpen.value = false; mmSent.value = null }
    const addMinimax = () => {
      if (mmSent.value) return
      mmSent.value = { email: mmEmail.value }
      act('quota-mm-add', { email: mmEmail.value, key: mmKey.value })
    }
    watch(() => props.st.quotaReaders?.minimaxTry?.n, () => {
      const r = props.st.quotaReaders?.minimaxTry
      if (!r || mmSent.value?.email !== r.email) return
      if (r.ok) clearMinimax()
      else mmSent.value = null
    })
    const quotaCard = computed(() => (props.st.quotaReaders && mmSent.value ? { ...props.st.quotaReaders, busy: true } : props.st.quotaReaders))
    watch(() => cat.value === 'devices' && curDev.value?.self === true && view.value === 'info', on => { if (!on) clearMinimax() })
    onBeforeUnmount(clearMinimax)
    const pickFile = ev => { const f = ev.target.files?.[0]; ev.target.value = ''; if (f) emit('avatar-file', f) }
    const installPanel = computed(() => (props.installUi ? installPanelProps(props.st.install) : null))
    const { lay: windowLay } = useLayout(props)
    const closeOptions = CLOSE_CHOICES.map(value => ({ value, label: CLOSE_LABEL[value] }))
    const remoteGuide = useRemoteGuide({ dev: () => curDev.value, flow: () => props.remoteCli, installUi: () => props.installUi, unread: () => Boolean(props.st.rosterUnread), act, launch: v => emit('launch', v) })
    let takeoverHeld = null
    let takeoverBusy = false
    watch(() => Boolean(props.st.taskMgr?.takeover), on => { if (on) takeoverHeld = props.dialogHolds?.takeover(() => { if (takeoverBusy) return false; act('tm-cancel'); return true }) ?? null; else { takeoverHeld?.(); takeoverHeld = null; takeoverBusy = false } })
    onBeforeUnmount(() => takeoverHeld?.())
    let forgetHeld = null
    watch(() => Boolean(forgetBox.value), on => {
      if (on) forgetHeld = props.dialogHolds?.forget(forget.no) ?? null
      else { forgetHeld?.(); forgetHeld = null }
    })
    return { numBox, rootEl, remoteGuide, installPanel, renameFailOf, ADD_TEXT, add, addSt, askRevoke, revocable, revokeNow, startAdd, pairCloud, addCloud, addPc, addCancel, openVendors, keepOpen, panelLayout, detailLayout, deviceHead, peerBlockedLayout, renameTexts, PHONE_KNOWN_TEXT, LAUNCH_MAX_NOTE, TM, openTasks, KNOWN, deskFpMark, groupFp, shortFp, NAME_MAX, deviceNameError, view, setView, curBlocked, curForgotten, blockedKey, knownReadError, retryKnown, forgetFailLine, deskRowFp, deskRowBlocked, deviceListLayout, deviceDetailLayout, deviceFp, deskFp, openInfo, renaming, renameText, renameErr, renameStart, renameCancel, renameSave, joined, removed, curKnown, phoneKnown, forgetBox, forget, gripKey, rowLine,
      accountLayout, piAwayOf, acctView, acctViewBar, pickAcctView: pickAccountView, wallCells, wallPartners, QUOTA_TEXT, shareKey, mmEmail, mmKey, mmOpen, addMinimax, quotaCard, devRows, authSwitchRow, cloudSlotOf, rowResult, pickMenu, pressShareYes, accountMenuItems, shareConfirmOf, loginLostOf, loginNotices, reloginHere, reloginAttrs, askLocalRelogin, localReloginRowOf, busyNow, pressDev,
      act, setTakeoverBusy: busy => { takeoverBusy = busy }, usageTab, profileLayout, updateList, updateLayout, updateReload, notifyList, notifyLayout, notifyValues, notifyToggle, voiceList, voiceLayout, about, aboutLayout, aboutLogViewer, aboutLogShare, modLine: modStatusLine, modAction, pickFile, USAGE_NOTE, accountLine, termServerHelp, termServerStateLine, termFetchLine, TERM_SERVER_MISSING_NOTE, TERM_FIXED_NOTE, termFixedProblem, termServerWhyLine, keyProtectionNote,
      rp, REPLACE_TEXT, cat, catIcon, ROSTER_TEXT, usedOnText, DESK_RELOGIN_TEXT, switchTargets, devs, curDev, askRemove, backToList, removeNow, dragKey, overKey, overAfter, gripDown, gripMove, gripUp, gripCancel, DEVICE_TEXT, canRemoveRow, NO_QUOTA_TEXT, isIncomplete: loginIncomplete, INCOMPLETE_LABEL, INCOMPLETE_REASON, usableAt: a => usableAtText(a),
      handoffHelp, AUTO_CHOICES, AUTO_LABEL, STT_LANGS, STT_LANG_LABEL, STT_MODELS, STT_MODEL_LABEL,
      lookList, lookLayout, caps, WEB_LOCK_TEXT, hostReady: () => host.available,
      closeOptions, windowLay,
      ADVANCED_KEY, ADVANCED_TEXT, advancedKey, advancedToolHead, advancedTools, notInstalledText, advVendor, isAdvanced, advancedLayout, AVATAR_STYLE_PAGE,
      SECURITY_KEY, SECURITY_TEXT, securityAside, phones, bridgeFail,
    }
  },
  template: `<div class="list settings panel-set" :data-cat="cat" ref="rootEl">
      <h2 :class="['panel-h', 'panel-h-tabbed']" v-if="title && !(catKey === 'devices' && curDev) && !acctViewBar">{{ title }}</h2>
      <div class="panel-hbar" v-else-if="title && acctViewBar"><h2 class="panel-h panel-h-tabbed">{{ title }}</h2><asn-account-view-toggle :value="acctView.value" @pick="pickAcctView"></asn-account-view-toggle></div>
      <!-- 頭像風格（#2826）：「個人」底下的一頁，畫面在共用元件 AsnAvatarStylePage -->
      <asn-avatar-style-page v-if="catKey === AVATAR_STYLE_PAGE" :layout="profileLayout" :self="st.avSelf" :mates="st.avMates" @pick="id => act('avatar-style', id)" @back="act('open-setting', 'me')"></asn-avatar-style-page>
      <narrow-profile v-if="catKey === 'me' && profileApi" :api="profileApi" :st="st" :me-av="meAv" :autostart="caps.autostart" :locked="webLock" :now-playing-row="!phone" :now-playing="st.nowPlaying?.on === true" @now-playing="on => act('now-playing', on)" @pick-avatar="pickFile" @remove-avatar="act('avatar-remove')" @open-avatar-style="act('open-setting', AVATAR_STYLE_PAGE)" @status="v => act('me-status', v)" @psm="v => act('me-psm', v)"></narrow-profile>
      <asn-notify-panel v-if="cat === 'notify'" :items="notifyList" :values="notifyValues" :layout="notifyLayout" :push="st.push" :browser="st.browserNotify ?? undefined" @toggle="notifyToggle" @push="on => act('push', on)" @browser="on => act('browser-notify', on)"></asn-notify-panel>
      <asn-voice-panel v-if="cat === 'notify' && st.voice" :items="voiceList" :cfg="st.voice.cfg" :voices="st.voice.voices" :voices-failed="st.voice.voicesFailed === true" :enabled="st.voice.enabled === true" :note="st.voice.note" :stt-help="st.voice.sttHelp || ''" :install-busy="st.voice.installBusy" :stt-ready="st.voice.sttReady" :preview="typeof st.voice.preview === 'boolean' ? st.voice.preview : null" :preview-off="st.voice.previewOff === true" :mic-state="st.voice.micState || ''" :mic-settings="st.voice.micSettings === true" :layout="voiceLayout" @save="patch => act('voice-save', patch)" @install="act('voice-install')" @preview="act('voice-preview')" @mic-settings="act('voice-mic-settings')"></asn-voice-panel>
      <notice-prefs-panel v-if="cat === 'notices'" :layout="panelLayout" :locked="webLock"></notice-prefs-panel>
      <template v-if="cat === 'accounts'">
        <div class="dv-set dv-acctpage">
          <div class="dv-acctnotes" v-if="st.accounts">
            <template v-if="caps.hostAgents">
              <asn-note v-if="st.accounts.current && !st.accounts.current.saved">目前登入的 {{ st.accounts.current.email }} 還沒加入帳號庫，ASN 會在一分鐘內自動加入，加入後才能切換到別的帳號。</asn-note>
              <asn-status v-else-if="st.accounts.currentErr" kind="fail" :text="st.accounts.currentErr + '。請確認 Claude 是否還登入著，或稍後再看。'"></asn-status>
              <small v-else-if="!st.accounts.current">這台電腦目前沒有 Claude 登入。</small>
            </template>
            <small v-if="st.accounts.autoNote" role="status">{{ st.accounts.autoNote }}</small>
            <asn-status v-if="st.accounts.msg" :kind="st.accounts.msgKind" :text="st.accounts.msg"></asn-status>
          </div>
          <asn-account-list v-if="st.myAccounts && acctView.value !== 'wall'" :layout="accountLayout" :title="st.myAccounts.title" :empty="st.myAccounts.empty || ''" :notices="loginNotices" :vendors="st.myAccounts.vendors" :pairable="Boolean(cloudClaim)" :device-count="devs.length" adds-device :add-pick="addPick" @add="addCloud" @add-pc="addPc" :open-vendors="openVendors" @open-change="keepOpen">
                <template #card="{ vendor: v, acct: a }">
                  <asn-account-card :vendor="v.key" :acct="a" :rows="devRows(v.key, a)" :cloud="cloudSlotOf(v.key, a)" :pairable="Boolean(cloudClaim)" :login-lost="loginLostOf(v.key, a)" :busy="busyNow" :layout="accountLayout" :result-of="node => rowResult(v.key, a, node)" :relogin-disabled="b => reloginHere(b.node)" @switch="b => pressDev(v.key, a, b)" @relogin="b => pressDev(v.key, a, b)" @pair="pairCloud" @partners="b => cloudClaim.partners.show(b)">
                    <template #menu>
                      <asn-more-menu v-if="caps.quotaReader && st.quotaReaders" :items="accountMenuItems(a.shared, v.key === 'claude' && (st.accounts?.list || []).some(x => x.email === a.account), (st.accounts?.list || []).some(x => x.email === a.account && x.current) ? QUOTA_TEXT.deleteCurrentWhy : '')" :disabled="st.quotaReaders.busy" :disabled-why="st.quotaReaders.busy ? QUOTA_TEXT.menuBusyWhy : ''" :label="'更多動作 ' + a.account" @pick="pickMenu(v.key, a, $event)"></asn-more-menu>
                    </template>
                    <template #dev-extra="{ b }">
                      <asn-account-action v-if="b.state === 'relogin' && reloginHere(b.node)" v-bind="reloginAttrs(b.label)" @yes="act('relogin-yes')" @no="act('relogin-no')" @close="act('relogin-close')"></asn-account-action>
                    </template>
                    <template #foot>
                    <asn-confirm class="dv-shareconfirm" v-if="st.quotaReaders && shareConfirmOf(st.quotaReaders.confirm, shareKey(v.key, a.account))" :danger="shareConfirmOf(st.quotaReaders.confirm, shareKey(v.key, a.account)).danger" :busy="st.quotaReaders.busy" :text="shareConfirmOf(st.quotaReaders.confirm, shareKey(v.key, a.account)).text" :yes="shareConfirmOf(st.quotaReaders.confirm, shareKey(v.key, a.account)).yes" :no="QUOTA_TEXT.shareCancel" @yes="pressShareYes(v.key, a)" @no="act('quota-cancel')"></asn-confirm>
                    <asn-confirm class="dv-shareconfirm" v-if="v.key === 'claude' && st.accounts?.confirmDel === a.account" danger :busy="st.accounts.busy" :text="QUOTA_TEXT.deleteWarn" :yes="QUOTA_TEXT.deleteAccount" :no="QUOTA_TEXT.shareCancel" @yes="act('acct-remove', { email: a.account, confirmed: true })" @no="act('acct-remove-cancel')"></asn-confirm>
                    <asn-status class="dv-sharemsg" v-if="st.quotaReaders && st.quotaReaders.shareMsg && st.quotaReaders.shareMsg.key === shareKey(v.key, a.account)" :kind="st.quotaReaders.shareMsg.ok ? 'ok' : 'fail'" :text="st.quotaReaders.shareMsg.text"></asn-status>
                    <div class="dv-code" aria-live="polite" v-if="st.quotaReaders && st.quotaReaders.code && st.quotaReaders.code.key === shareKey(v.key, a.account)">
                      <b>{{ QUOTA_TEXT.codeTitle }}</b>
                      <code>{{ st.quotaReaders.code.value }}</code>
                      <small>{{ QUOTA_TEXT.codeOnce }}</small>
                      <span class="dv-ibtns">
                        <asn-button level="text" @click="act('quota-copy')">{{ st.quotaReaders.copied ? QUOTA_TEXT.copied : QUOTA_TEXT.copy }}</asn-button>
                        <asn-button level="text" @click="act('quota-close')">{{ QUOTA_TEXT.close }}</asn-button>
                      </span>
                    </div>
                    </template>
                  </asn-account-card>
                </template>
                <asn-remote-login-rows v-if="remoteCli" :flow="remoteCli" :devs="st.devices || []"></asn-remote-login-rows>
            <asn-add-pick-drawer :add-pick="addPick" :vendors="st.myAccounts.vendors" @add="addCloud" @add-pc="addPc"></asn-add-pick-drawer>
          </asn-account-list>
          <asn-quota-wall v-else-if="st.myAccounts" :cells="wallCells" :layout="accountLayout" :partners-of="wallPartners" :drawer="quotaWall" @partner="id => $emit('buddy', id)"></asn-quota-wall>
          <small class="dv-none" v-else>{{ caps.accountRoster ? ROSTER_TEXT.noList : WEB_LOCK_TEXT.accounts }}</small>
        </div>
      </template>
      <asn-advanced-settings v-if="isAdvanced" :layout="advancedLayout" :vendor="advVendor" @open="v => act('open-setting', advancedKey(v))" @back="act('open-setting', ADVANCED_KEY)">
        <template #tools="{ vendor }">
          <template v-if="caps.hostAgents">
            <asn-setting-section class="launch-set" v-for="t in advancedTools(st.launch?.tools, vendor)" :key="t.id" :title="advancedToolHead(vendor)" :aside="ADVANCED_TEXT.scopeLocal">
              <asn-setting-row label="版本與登入">
                <template v-if="t.installed">
                  <span class="launch-ver">{{ t.version || '已安裝' }}</span>
                  <span class="launch-latest" :class="'k-' + t.view.latest.kind">{{ t.view.latest.text }}</span>
                  <span class="launch-login" :class="'k-' + t.view.login.kind">{{ t.view.login.text }}</span>
                </template>
                <asn-note class="launch-state" v-else>{{ notInstalledText(t.installHint, st.launch.checking) }}</asn-note>
                <asn-button :disabled="st.launch.checking" @click="act('launch-recheck')">{{ st.launch.checking ? '正在檢查…' : '重新檢查' }}</asn-button>
                <template #under v-if="t.install">
                  <div class="launch-install-row" v-if="t.install.showButton"><asn-button level="primary" class="launch-act" :disabled="t.install.blocked" @click="act('launch-install-ask', { toolId: t.install.toolId, kind: t.install.liveKind })">{{ t.install.label }}</asn-button></div>
                  <asn-note class="launch-install-box" v-if="t.install.note">{{ t.install.note }}</asn-note>
                  <asn-confirm class="launch-install-box" v-if="t.install.confirm" :text="t.install.confirm.text" :yes="t.install.confirm.yes" :no="t.install.confirm.no" @yes="act('launch-install-yes')" @no="act('launch-install-no')"></asn-confirm>
                  <asn-status class="launch-install-box" v-if="t.install.running" kind="busy" :text="t.install.running"></asn-status>
                  <asn-status class="launch-install-box" v-if="t.install.result" :kind="t.install.result.ok ? 'ok' : 'fail'" :text="t.install.result.text"></asn-status>
                </template>
              </asn-setting-row>
            </asn-setting-section>
            <asn-status v-if="!advancedTools(st.launch?.tools, vendor).length" kind="unreadable" :text="ADVANCED_TEXT.unread"></asn-status>
          </template>
        </template>
        <template #claude>
          <div class="asn-window-set" :class="windowLay">
          <other-account-auto-panel :locked="webLock"></other-account-auto-panel>
          <template v-if="caps.bridge">
          <asn-setting-section :title="ADVANCED_TEXT.handoff" :aside="ADVANCED_TEXT.scopeLocal" aria-label="自動交接與提示">
            <template v-if="st.bridge">
            <asn-setting-row label="壓縮">
              <span class="chk-num"><input class="set-input num" type="number" min="2" max="10" :value="numBox.value('compactN')" :disabled="st.bridge.busy" @input="numBox.input('compactN', $event)" @blur="numBox.blur('compactN')" @change="numBox.change('compactN', $event)" aria-label="壓縮幾次" /><span>次自動交接</span></span>
              <asn-toggle :model-value="!!st.bridge.compactHandoff" :disabled="st.bridge.busy" aria-label="壓縮" @change="v => act('bridge-compact', v)"></asn-toggle>
            </asn-setting-row>
            <asn-setting-row label="總額度用到" :help="handoffHelp()">
              <span class="chk-num"><input class="set-input num" type="number" min="50" max="99" :value="numBox.value('compactQuota')" :disabled="st.bridge.busy" @input="numBox.input('compactQuota', $event)" @blur="numBox.blur('compactQuota')" @change="numBox.change('compactQuota', $event)" aria-label="總額度用到幾趴以前仍自動交接" /><span>% 以前仍自動交接</span></span>
            </asn-setting-row>
            <asn-setting-row label="近期狀態回報">
              <asn-toggle :model-value="!!st.bridge.statusNudge" :disabled="st.bridge.busy" aria-label="近期狀態回報" @change="v => act('bridge-status-nudge', v)"></asn-toggle>
              <template #under><small>夥伴超過 1 小時沒更新狀態、也沒寄信時，在它下一封本來就會收到的信後面請它更新；不另外寄信，每小時最多一次。</small></template>
            </asn-setting-row>
            <asn-setting-row label="夥伴卡住時跳提示" help="ASN 會定時看夥伴視窗的畫面，停在要你回答的地方時，在這台電腦跳提示；權限詢問可以直接按允許或拒絕。沒傳到其他設備的提示，那邊只看得到「等你回答：權限」這類固定字。只對由 ASN 開的 Claude 夥伴有作用。上面的「換帳號後自動選繼續」開著時，這裡關掉了仍會看畫面，只找換帳號那一種。">
              <asn-toggle :model-value="!!st.bridge.screenWatch" :disabled="st.bridge.busy" aria-label="夥伴卡住時跳提示" @change="v => act('bridge-screen-watch', v)"></asn-toggle>
            </asn-setting-row>
            <asn-setting-row :label="SECURITY_TEXT.permPhone" :help="SECURITY_TEXT.permPhoneNote">
              <asn-toggle :model-value="!!st.bridge.permPhone" :disabled="st.bridge.busy" :aria-label="SECURITY_TEXT.permPhone" @change="v => act('bridge-perm-phone', v)"></asn-toggle>
            </asn-setting-row>
            <small v-if="st.bridge.error">{{ st.bridge.error }}</small>
            </template>
            <asn-status v-else kind="unreadable" :text="ADVANCED_TEXT.unread"></asn-status>
            <asn-setting-row :label="SECURITY_TEXT.remoteControl" :help="SECURITY_TEXT.remoteControlNote">
              <asn-toggle :model-value="st.launch?.claudeRemoteControl === true" :aria-label="SECURITY_TEXT.remoteControl" @change="v => act('launch-remote-control', v)"></asn-toggle>
              <template #under>
                <asn-status v-if="st.launch?.remoteControlMsg" kind="fail" :text="st.launch.remoteControlMsg"></asn-status>
                <small v-if="st.launch?.accountSecurityPending" role="status">{{ st.launch.accountSecurityPending }}</small>
              </template>
            </asn-setting-row>
          </asn-setting-section>
          <asn-setting-section title="Claude 外掛" aria-label="Claude 外掛" v-if="modLine(st.accounts && st.accounts.mod)">
            <small class="asn-sec-line" role="status">{{ modLine(st.accounts.mod, st.accounts.modFresh) }}</small>
            <div class="asn-sec-line" v-if="modAction(st.accounts.mod)">
              <asn-button @click="act('mod-install')">{{ modAction(st.accounts.mod) }}</asn-button>
            </div>
          </asn-setting-section>
          </template>
          <div class="m-card" v-else><asn-note>{{ ADVANCED_TEXT.phoneOthers }}</asn-note></div>
          </div>
        </template>
        <template #minimax>
          <asn-minimax-accounts v-if="caps.hostAgents && st.accounts?.minimax?.on" :st="st.accounts.minimax" :busy="st.accounts.busy" @act="act"></asn-minimax-accounts>
        </template>
        <template #pi>
          <template v-if="caps.hostAgents">
          <section class="set-card" aria-label="pi 與 ASN 互通" v-if="st.piSetup">
            <b>{{ st.piSetup.title }}</b>
            <small v-for="(l, i) in st.piSetup.lines" :key="i">{{ l }}</small>
            <small v-if="st.piSetup.docUrl"><a :href="st.piSetup.docUrl" @click.prevent="act('open-link', st.piSetup.docUrl)">{{ st.piSetup.docLabel }}</a></small>
            <small v-if="st.piSetup.consent">{{ st.piSetup.consent }}</small>
            <div class="upd-row">
              <asn-button level="primary" v-if="st.piSetup.showAsk" :disabled="st.piSetup.busy" @click="act('pi-setup-ask')">{{ st.piSetup.askLabel }}</asn-button>
              <asn-button v-if="st.piSetup.showCancel" :disabled="st.piSetup.busy" @click="act('pi-setup-cancel')">{{ st.piSetup.cancelLabel }}</asn-button>
              <asn-button level="primary" v-if="st.piSetup.showAgree" :disabled="st.piSetup.busy" @click="act('pi-setup-install')">{{ st.piSetup.agreeLabel }}</asn-button>
              <asn-button v-if="st.piSetup.showReinstall" :disabled="st.piSetup.busy" @click="act('pi-setup-install')">{{ st.piSetup.reinstallLabel }}</asn-button>
              <asn-button v-if="st.piSetup.showRemove" :disabled="st.piSetup.busy" @click="act('pi-setup-remove')">{{ st.piSetup.removeLabel }}</asn-button>
              <asn-button v-if="st.piSetup.showLogin" @click="act('pi-login')">{{ st.piSetup.loginLabel }}</asn-button>
            </div>
            <asn-status v-if="st.piSetup.msg && st.piSetup.failed" kind="fail" :text="st.piSetup.msg"></asn-status>
            <small v-else-if="st.piSetup.msg" role="status">{{ st.piSetup.msg }}</small>
          </section>
          <asn-status v-else kind="unreadable" :text="ADVANCED_TEXT.piUnread"></asn-status>
          </template>
          <div class="m-card" v-else><b>{{ ADVANCED_TEXT.phonePiTitle }}</b><asn-note>{{ ADVANCED_TEXT.phonePi }}</asn-note></div>
        </template>
      </asn-advanced-settings>
      <template v-if="cat === 'devices'">
        <div class="dv-set" v-if="addSt && addSt.page">
          <asn-add-device :flow="add" :accounts="st.myAccounts || null" @cancel="addCancel"></asn-add-device>
        </div>
        <div class="dv-set" v-else>
          <div class="dv-installbox" v-if="installPanel">
            <asn-account-action v-if="installPanel.active" :layout="accountLayout" alert-on-fail :stage="installPanel.stage" :ok="installPanel.ok" :title="installPanel.title" :body="installPanel.body" :yes="installPanel.yes" :no="installPanel.no" :text="installPanel.text" :note="installPanel.note" :close="installPanel.close" @yes="act('install-yes')" @no="act('install-no')" @close="act('install-close')"></asn-account-action>
            <span class="dv-ibtns" v-if="installPanel.showCancel"><asn-button @click="act('install-cancel')">{{ installPanel.cancelLabel }}</asn-button></span>
            <span class="dv-ibtns" v-if="installPanel.showTerminal"><asn-button @click="act('install-terminal')">{{ installPanel.terminalLabel }}</asn-button></span>
            <asn-status v-if="installPanel.msg" kind="fail" :text="installPanel.msg"></asn-status>
          </div>
          <template v-if="!curDev">
            <div class="ad-add" v-if="add">
              <asn-button class="ad-add-pc" @click="startAdd('pc')">{{ ADD_TEXT.buttons.pc }}</asn-button>
              <asn-button class="ad-add-agent" @click="startAdd('agent')">{{ ADD_TEXT.buttons.agent }}</asn-button>
              <asn-button class="ad-add-host" @click="startAdd('host')">{{ ADD_TEXT.buttons.host }}</asn-button>
            </div>
            <asn-status v-if="addSt && addSt.listMsg" :kind="addSt.listKind" :text="addSt.listMsg"></asn-status>
            <!-- 「換新電腦」取代卡片：畫面在共用元件 AsnDeviceReplace（#1763 C7b-1）；選誰、保留、取代的處理仍在樞紐（replace-pick／replace-keep／replace-do） -->
            <asn-device-replace :layout="deviceDetailLayout" :cards="rp.cards" :state="rp" @pick="(id, old) => act('replace-pick', { node: id, old })" @keep="id => act('replace-keep', id)" @replace="(id, sel) => act('replace-do', { node: id, old: sel })"></asn-device-replace>
            <!-- 畫面在共用元件 AsnDeviceList／AsnDeviceRow（#1763 C7a）；排序、恢復、忘記的行為仍在這個檔 -->
            <asn-device-list :layout="deviceListLayout":devs="devs" :drag="{ key: dragKey, over: overKey, after: overAfter }" :removed="removed" :row-line="rowLine" :fp-of="deskRowFp" :blocked-of="deskRowBlocked" :blocked-text="KNOWN.blockedTag" :forget-busy="Boolean(st.known && st.known.busy)" :forget-note="phone ? PHONE_KNOWN_TEXT.forgetNote : null" :read-error="knownReadError"
              @open="openInfo" @grip-down="gripDown" @grip-move="gripMove" @grip-up="gripUp" @grip-cancel="gripCancel" @grip-key="gripKey" @restore="r => act('device-restore', r.key)" @forget="r => forget.ask(r.peer)" @retry="retryKnown"></asn-device-list>
            <asn-status v-if="st.rosterUnread" kind="unreadable" :text="DEVICE_TEXT.othersUnreadable" retry @retry="act('roster-refresh')"></asn-status>
            <asn-status v-if="forgetFailLine" kind="fail" :text="forgetFailLine"></asn-status>
            <asn-web-sessions v-if="hostReady()" :layout="deviceListLayout"><template #idle><asn-web-idle :layout="deviceListLayout"></asn-web-idle></template></asn-web-sessions>
          </template>
          <asn-device-detail v-else :layout="detailLayout" :head="deviceHead" :dev="curDev" :guided="remoteGuide.on" :known="phoneKnown || curKnown" :known-error="peerVerify ? peerVerify.kp.listError : ''" :note="peerVerify ? peerVerify.ownNote() : ''" :device-fp="deskFp" :asn-update="deviceUpdate" :avatar-of="avatarOf" @asn-update="$emit('device-update')" @buddy="$emit('buddy', $event)" :known-st="phone ? null : st.known" :quota="quotaCard" :quota-text="QUOTA_TEXT" :accounts="st.accounts" :pane="view === 'tasks' && !st.taskMgr ? 'info' : view" @pane="setView" :ask-remove="askRemove" :revocable="revocable" :ask-revoke="askRevoke" :revoke-busy="Boolean(addSt && addSt.busy)" :revoke-note="(addSt && addSt.listMsg) || ''" :revoke-kind="(addSt && addSt.listKind) || 'fail'" @revoke-ask="askRevoke = true" @revoke-no="askRevoke = false" @revoke-yes="revokeNow"
            :rename-locked="webLock ? WEB_LOCK_TEXT.rename : ''" :renaming="renaming" v-model:name-model="renameText" :name-hint="renameErr" :rename-texts="renameTexts" :name-busy="Boolean(st.known && st.known.busy)" :extra-tabs="!phone && curDev.self && Boolean(st.taskMgr)" :usage-tab="usageTab" :rename-fail="renameFailOf(curDev)" :error="(st.known && st.known.error) || ''" v-model:mm-open-model="mmOpen" v-model:mm-email-model="mmEmail" v-model:mm-key-model="mmKey"
            @back="backToList" @act="act" @rename-start="renameStart" @rename-save="renameSave" @rename-cancel="renameCancel" @show-back="act('device-show', curDev.key)" @remove-ask="askRemove = true" @remove-yes="removeNow" @remove-no="askRemove = false" @mm-add="addMinimax">
            <template #before>
            <asn-peer-blocked v-if="curBlocked && curKnown" :layout="peerBlockedLayout" :notice="KNOWN.reacceptNotice(curDev.identity.title)" :reaccept="KNOWN.reaccept" :busy="st.known.busy" @ask="forget.askReaccept(curKnown)"></asn-peer-blocked>
            <asn-peer-forgotten v-if="curForgotten" :layout="peerBlockedLayout" :note="KNOWN.forgottenNote" :restore="KNOWN.restore" :busy="st.known.busy" @restore="act('known-restore', curDev.key)"></asn-peer-forgotten>
            </template>
            <template #fp>
              <asn-peer-fingerprint v-if="phoneKnown" :known="phoneKnown" :caps="caps" :busy="peerVerify.vp.busy" :texts="peerVerify.texts" @confirm="peerVerify.confirmKnown(phoneKnown)"></asn-peer-fingerprint>
              <p class="m-dv-fprow" v-else-if="deviceFp"><code class="m-dv-fp" :aria-label="KNOWN.fingerprint">{{ deviceFp }}</code></p>
            </template>
            <template #tabs>
              <asn-button class="dv-tasks" v-if="!phone && curDev.self && st.taskMgr" :aria-pressed="view === 'tasks'" @click="setView('tasks')">{{ TM.entry }}</asn-button>
            </template>
            <template #tasks>
            <div class="tm" v-if="view === 'tasks' && st.taskMgr">
              <asn-note v-if="st.taskMgr.dupBanner">{{ st.taskMgr.dupBanner }}</asn-note>
              <asn-status v-if="st.taskMgr.error" kind="fail" :text="st.taskMgr.error"></asn-status>
              <small v-if="!st.taskMgr.loaded && !st.taskMgr.error">{{ TM.refreshing }}</small>
              <small v-if="st.taskMgr.empty">{{ TM.empty }}</small>
              <task-tree v-if="st.taskMgr.rows.length" :tree="st.taskMgr.tree" :busy="st.taskMgr.busy" @act="act"></task-tree>
              <details class="tm-known" v-if="st.taskMgr.known.length">
                <summary>認得但目前沒在跑（{{ st.taskMgr.known.length }}）</summary>
                <ul>
                  <li v-for="k in st.taskMgr.known" :key="k.who || k.name"><span class="tm-kname">{{ k.name }}</span><small>{{ k.engine }}</small><asn-button v-if="k.canWake" :disabled="st.taskMgr.busy" @click="act('tm-wake', k.who)">{{ k.doing ? TM.waking : TM.wake }}</asn-button><small v-else-if="k.why">{{ k.why }}</small></li>
                </ul>
                <small>重開機後會自動接回的名字；要接回請按「喚醒」，不在這裡停止。</small>
              </details>
              <asn-dialog v-if="st.taskMgr.confirm" :layout="panelLayout" show-title :busy="st.taskMgr.confirm.busy" :title="st.taskMgr.confirm.title" @close="act('tm-cancel')">
                <div class="tm-facts"><p v-for="l in st.taskMgr.confirm.lines" :key="l">{{ l }}</p></div>
                <asn-note v-for="n in st.taskMgr.confirm.notes" :key="n">{{ n }}</asn-note>
                <asn-status v-if="st.taskMgr.confirm.result" :kind="st.taskMgr.confirm.busy ? 'busy' : 'fail'" :text="st.taskMgr.confirm.result"></asn-status>
                <asn-actions class="partner-actions">
                  <asn-button :disabled="st.taskMgr.confirm.busy" @click="act('tm-cancel')">{{ TM.cancel }}</asn-button>
                  <asn-button state="danger" class="tm-confirm" :disabled="st.taskMgr.confirm.busy" @click="act('tm-confirm')">{{ st.taskMgr.confirm.busy ? TM.stopping : st.taskMgr.confirm.ok }}</asn-button>
                </asn-actions>
              </asn-dialog>
            </div>
            </template>
            <template #usage>
        <div class="usage-set">
          <div class="upd-row">
            <asn-button @click="act('usage-refresh')" :disabled="st.usage.loading">重新整理</asn-button>
            <small role="status">{{ st.usage.loading ? '正在讀取本機記錄…' : (st.usage.updated ? '更新於 ' + st.usage.updated : '') }}</small>
          </div>
          <small>{{ USAGE_NOTE }}</small>
          <asn-status v-if="st.usage.error" kind="fail" :text="st.usage.error"></asn-status>
          <template v-if="st.usage.data">
            <small v-if="st.usage.data.empty">{{ st.usage.data.empty }}</small>
            <section class="set-card usage-card" v-for="p in st.usage.data.periods" :key="p.key" :aria-label="p.label">
              <header class="vendor-h"><b>{{ p.label }}</b><span class="usage-cost">約 {{ p.cost }}</span></header>
              <small>{{ p.tokens }} 個 token、{{ p.messages }} 則回覆</small>
              <small>{{ p.detail }}</small>
              <table class="usage-tbl" v-if="p.models.length">
                <thead><tr><th>模型</th><th>token</th><th>估算成本</th></tr></thead>
                <tbody><tr v-for="m in p.models" :key="m.model"><td>{{ m.model }}</td><td>{{ m.tokens }}</td><td>{{ m.cost }}</td></tr></tbody>
              </table>
            </section>
            <small v-if="st.usage.data.unpriced">{{ st.usage.data.unpriced }}</small>
            <small v-if="st.usage.data.borrowed">{{ st.usage.data.borrowed }}</small>
            <small>{{ st.usage.data.priceLine }}</small>
          </template>
        </div>
            </template>
            <template #auth-more="{ dev }"><asn-pi-logins v-if="dev.self && st.piLogins" :st="st.piLogins" @act="act"></asn-pi-logins><asn-pi-logins v-else-if="piAwayOf(dev)" away :online="dev.online" :st="piAwayOf(dev)"></asn-pi-logins></template>
            <template #auth-new="{ dev }"><asn-auth-entry kind="new" :dev="dev" :api="accountAuth"></asn-auth-entry></template>
            <template #auth-side="{ dev, account }"><asn-account-switch v-if="!caps.accountRoster" :row="authSwitchRow(dev, account)" :busy="busyNow" @switch="b => pressDev('claude', { account: account.email }, b)"></asn-account-switch></template>
            <template #auth-row="{ dev, account }"><asn-auth-entry kind="row" :dev="dev" :account="account" :api="accountAuth" @authorize="askLocalRelogin"></asn-auth-entry><asn-account-switch-result v-if="!caps.accountRoster" :result="rowResult('claude', { account: account.email }, dev.key)"></asn-account-switch-result><asn-account-action v-if="reloginHere(dev.key) && localReloginRowOf(dev, account)" v-bind="reloginAttrs(dev.label)" @yes="act('relogin-yes')" @no="act('relogin-no')" @close="act('relogin-close')"></asn-account-action></template>
            <template #after><asn-remote-cli-box v-if="remoteCli" :flow="remoteCli" :dev="curDev" :install-ui="installUi" :guide="remoteGuide" :relogin-box="remoteGuide.device && reloginHere(curDev.key) && st.relogin.kind === 'remote' ? reloginAttrs(curDev.label) : null" @relogin-yes="act('relogin-yes')" @relogin-no="act('relogin-no')" @relogin-close="act('relogin-close')"></asn-remote-cli-box></template>
          </asn-device-detail>
        </div>
      </template>
      <template v-if="catKey === 'look'">
        <asn-look-panel :items="lookList" :skin="st.skin" :values="st" :layout="lookLayout" @skin="k => act('skin', k)" @pick="p => act(p.key, p.value)" :usage-bar="usageBar" @usage-bar="on => $emit('usage-bar', on)"></asn-look-panel>
      </template>
      <div v-if="cat === SECURITY_KEY" class="asn-window-set" :class="windowLay">
        <security-account-panel :screen="screen" :editable="!webLock" :phone-rows="!webLock && !caps.hostAgents"></security-account-panel>
        <template v-if="caps.hostAgents">
          <asn-setting-section :title="SECURITY_TEXT.launchHead" :aside="securityAside(['bridge-launch'])">
            <asn-setting-row v-if="st.bridge" label="允許我的其他設備替你的電腦開新夥伴" :help="SECURITY_TEXT.remoteLaunchNote">
              <asn-toggle :model-value="!!st.bridge.remoteLaunch" :disabled="st.bridge.busy" aria-label="允許我的其他設備替你的電腦開新夥伴" @change="v => act('bridge-launch', v)"></asn-toggle>
              <template #under><asn-status v-if="bridgeFail('bridge-launch')" kind="fail" :text="bridgeFail('bridge-launch')"></asn-status></template>
            </asn-setting-row>
            <asn-status v-else kind="unreadable" :text="ADVANCED_TEXT.unread"></asn-status>
          </asn-setting-section>
          <asn-setting-section :title="SECURITY_TEXT.viewHead" :aside="securityAside(['bridge-mobile-view', 'bridge-perm-phone', 'launch-remote-control'])">
            <template v-if="st.bridge">
              <asn-setting-row label="允許移動設備查看終端" help="關掉後，手機就不能看你電腦上夥伴的終端。">
                <asn-toggle :model-value="!!st.bridge.mobileView" :disabled="st.bridge.busy" aria-label="允許移動設備查看終端" @change="v => act('bridge-mobile-view', v)"></asn-toggle>
                <template #under><asn-status v-if="bridgeFail('bridge-mobile-view')" kind="fail" :text="bridgeFail('bridge-mobile-view')"></asn-status></template>
              </asn-setting-row>
              <asn-setting-row :label="SECURITY_TEXT.permPhone" :help="SECURITY_TEXT.permPhoneNote">
                <asn-toggle :model-value="!!st.bridge.permPhone" :disabled="st.bridge.busy" :aria-label="SECURITY_TEXT.permPhone" @change="v => act('bridge-perm-phone', v)"></asn-toggle>
                <template #under><asn-status v-if="bridgeFail('bridge-perm-phone')" kind="fail" :text="bridgeFail('bridge-perm-phone')"></asn-status></template>
              </asn-setting-row>
              <asn-status v-if="bridgeFail('')" kind="fail" :text="bridgeFail('')"></asn-status>
            </template>
            <asn-status v-else kind="unreadable" :text="ADVANCED_TEXT.unread"></asn-status>
            <asn-setting-row :label="SECURITY_TEXT.remoteControl" :help="SECURITY_TEXT.remoteControlNote">
              <asn-toggle :model-value="st.launch?.claudeRemoteControl === true" :aria-label="SECURITY_TEXT.remoteControl" @change="v => act('launch-remote-control', v)"></asn-toggle>
              <template #under>
                <asn-status v-if="st.launch?.remoteControlMsg" kind="fail" :text="st.launch.remoteControlMsg"></asn-status>
                <small v-if="st.launch?.accountSecurityPending" role="status">{{ st.launch.accountSecurityPending }}</small>
              </template>
            </asn-setting-row>
          </asn-setting-section>
          <asn-setting-section v-if="st.accounts" :title="SECURITY_TEXT.switchHead" :aside="securityAside(['acct-allow-switch'])">
            <asn-setting-row :label="SECURITY_TEXT.allowSwitch" :help="SECURITY_TEXT.allowSwitchNote">
              <asn-toggle :model-value="st.accounts.allowSwitch" :aria-label="SECURITY_TEXT.allowSwitch" @change="v => act('acct-allow-switch', v)"></asn-toggle>
              <template #under><asn-status v-if="st.accounts.msg" :kind="st.accounts.msgKind" :text="st.accounts.msg"></asn-status></template>
            </asn-setting-row>
          </asn-setting-section>
        </template>
        <asn-setting-section v-if="hostReady()" :title="SECURITY_TEXT.webIdleHead" :aside="securityAside(['app.web-idle'])">
          <asn-web-idle :layout="panelLayout"></asn-web-idle>
        </asn-setting-section>
        <template v-if="caps.hostAgents">
          <asn-setting-section :title="SECURITY_TEXT.limitsHead" :aside="securityAside(['launch-cwd-add', 'launch-max'])">
            <div class="launch-set" v-if="st.launch">
              <section class="launch-cwds" aria-label="可以開新夥伴的資料夾">
                <b class="launch-cwds-h">可以開新夥伴的資料夾</b>
                <ul class="launch-cwd-list" v-if="st.launch.cwdList.length">
                  <li v-for="p in st.launch.cwdList" :key="p"><span class="launch-cwd-path">{{ p }}</span><asn-button :aria-label="'移除 ' + p" @click="act('launch-cwd-remove', p)">移除</asn-button></li>
                </ul>
                <asn-status v-else-if="st.launch.unread" kind="unreadable" :text="ADVANCED_TEXT.unread"></asn-status>
                <asn-status v-else kind="empty" text="還沒有加入資料夾，按「加入資料夾…」選一個。"></asn-status>
                <div class="launch-cwd-add"><asn-button @click="act('launch-cwd-add')">＋ 加入資料夾…</asn-button></div>
                <ul class="launch-cwd-list suggest" v-if="st.launch.cwdSuggest.length">
                  <li v-for="p in st.launch.cwdSuggest" :key="p"><span class="launch-cwd-path">建議：{{ p }}</span><asn-button :aria-label="'加入 ' + p" @click="act('launch-cwd-suggest', p)">加入</asn-button></li>
                </ul>
                <asn-status v-if="st.launch.cwdMsg" kind="fail" :text="st.launch.cwdMsg"></asn-status>
              </section>
              <asn-status v-if="st.launch.msg" kind="fail" :text="st.launch.msg"></asn-status>
              <label class="launch-max">別的設備一小時最多替這台開
                <input class="set-input" type="number" min="1" max="20" :value="numBox.value('launchMax')" @input="numBox.input('launchMax', $event)" @blur="numBox.blur('launchMax')" @change="numBox.change('launchMax', $event)">
                個新夥伴
              </label>
              <asn-note id="set-note-launch-max">{{ LAUNCH_MAX_NOTE }}</asn-note>
            </div>
          </asn-setting-section>
          <asn-setting-section :title="SECURITY_TEXT.loginHead" :aside="securityAside(['known-login-ok'])">
            <asn-status v-if="phones.length" kind="warn" :text="KNOWN.loginOkWarn"></asn-status>
            <asn-setting-row v-for="p in phones" :key="p.dev.key" :label="p.dev.label">
              <asn-toggle :model-value="p.known.loginOk" :disabled="Boolean(st.known && st.known.busy)" :aria-label="KNOWN.loginOk + '：' + p.dev.label" @change="v => act('known-login-ok', { node: p.known.id, on: v })"></asn-toggle>
            </asn-setting-row>
            <asn-status v-if="!phones.length" kind="empty" :text="SECURITY_TEXT.noPhones"></asn-status>
            <asn-status v-if="st.known && st.known.loginFail" kind="fail" :text="st.known.loginFail.text"></asn-status>
          </asn-setting-section>
        </template>
        <asn-setting-section v-else><asn-note>{{ webLock ? SECURITY_TEXT.webNote : SECURITY_TEXT.phoneNote }}</asn-note></asn-setting-section>
      </div>
      <div v-if="catKey === 'window'" class="asn-window-set" :class="windowLay">
        <asn-setting-section title="關閉與啟動">
          <asn-setting-row label="關閉視窗時">
            <asn-select :model-value="st.closeTo" :options="closeOptions" label="關閉視窗時" @change="v => act('closeTo', v)"></asn-select>
            <template #under><asn-status v-if="st.prefFail?.at === 'closeTo'" kind="fail" :text="st.prefFail.text"></asn-status><small v-if="!st.trayOk">這台電腦建不起系統匣圖示，關閉視窗一律結束程式。</small></template>
          </asn-setting-row>
          <asn-setting-row v-if="st.autostart.supported" label="登入時自動啟動 ASN">
            <asn-toggle :model-value="!!st.autostart.on" :disabled="st.autostart.busy || (!!st.autostart.blocked && !st.autostart.on)" aria-label="登入時自動啟動 ASN" @change="v => act('autostart', v)"></asn-toggle>
            <template #under><small v-if="st.autostart.supported && (st.autostart.blocked || st.autostart.note)" :class="{ 'autostart-blocked': !!st.autostart.blocked }">{{ st.autostart.blocked || st.autostart.note }}</small></template>
          </asn-setting-row>
          <asn-setting-row v-if="st.guard && st.guard.supported" label="意外關閉時自動重新開啟" help="只在 ASN 意外關閉時重開，你自己按結束不會重開。">
            <asn-toggle :model-value="!!st.guard.on" :disabled="st.guard.busy || (!!st.guard.blocked && !st.guard.on)" aria-label="意外關閉時自動重新開啟" @change="v => act('guard', v)"></asn-toggle>
            <template #under>
              <small v-if="st.guard.blocked" class="autostart-blocked">{{ st.guard.blocked }}</small>
              <asn-note kind="warn" v-if="st.guard.paused">{{ st.guard.paused }}<template #action><asn-button :disabled="st.guard.busy" @click="act('guard-resume')">恢復自動重開</asn-button></template></asn-note>
            </template>
          </asn-setting-row>
        </asn-setting-section>
        <asn-setting-section v-if="st.bridge" title="夥伴">
          <asn-setting-row label="電腦重開後自動接回夥伴" help="重開前還開著、由 ASN 開的夥伴，登入 Windows 後會接回原本的對話。權限和原本相同，收到信就會繼續工作，也會用到額度。關掉就要自己按「喚醒」。">
            <asn-toggle :model-value="!!st.bridge.autoResume" :disabled="st.bridge.busy" aria-label="電腦重開後自動接回夥伴" @change="v => act('bridge-auto-resume', v)"></asn-toggle>
          </asn-setting-row>
          <asn-setting-row v-if="st.bridge.termServerFixed" data-term-fixed :label="TERM_FIXED_NOTE">
            <template #under>
              <asn-note kind="info" data-env-notice v-if="st.bridge.envNotice">{{ st.bridge.envNotice }}</asn-note>
              <template v-if="termFixedProblem(st.bridge).text">
                <small role="status" data-term-fixed-problem>{{ termFixedProblem(st.bridge).text }}</small>
                <span class="pair-btns" v-if="termFixedProblem(st.bridge).canRetry"><asn-button level="text" :disabled="st.bridge.busy" @click="act('bridge-term-fetch-retry')">重試</asn-button></span>
              </template>
            </template>
          </asn-setting-row>
          <asn-setting-row v-else-if="st.bridge.termServerSupported" label="夥伴共用同一個終端服務" :help="termServerHelp(st.bridge)">
            <asn-toggle :model-value="!!st.bridge.termServer" :disabled="st.bridge.busy || st.bridge.termServerLocked" aria-label="夥伴共用同一個終端服務" @change="v => act('bridge-term-server', v)"></asn-toggle>
            <template #under>
              <asn-note v-if="termServerStateLine(st.bridge)">{{ termServerStateLine(st.bridge) }}</asn-note>
              <asn-note v-if="termServerWhyLine(st.bridge)">{{ termServerWhyLine(st.bridge) }}</asn-note>
              <asn-note kind="info" data-env-notice v-if="st.bridge.envNotice">{{ st.bridge.envNotice }}</asn-note>
              <template v-if="termFetchLine(st.bridge).text">
                <small role="status">{{ termFetchLine(st.bridge).text }}</small>
                <span class="pair-btns" v-if="termFetchLine(st.bridge).canRetry"><asn-button level="text" :disabled="st.bridge.busy" @click="act('bridge-term-fetch-retry')">重試</asn-button></span>
              </template>
            </template>
          </asn-setting-row>
          <div class="asn-sec-line" v-else-if="st.bridge.termServerMissing"><small>{{ TERM_SERVER_MISSING_NOTE }}</small></div>
          <asn-note v-if="keyProtectionNote(st.bridge.keyProtection)">{{ keyProtectionNote(st.bridge.keyProtection) }}</asn-note>
        </asn-setting-section>
        <asn-setting-section v-if="st.bridge" title="收發信" :aside="st.bridge.running ? '這台的收發信由 ASN 負責' : ''" aria-label="收發信功能">
          <asn-setting-row label="沒指定收件人的信交給" help="寄來的信沒有指定收件視窗時，預設交給你本人，在對話裡標示「沒有指定收件人」。指定的視窗不在線時也會交給你本人。">
            <asn-text :model-value="st.bridge.unaddressedTo" :maxlength="100" :disabled="st.bridge.busy" placeholder="留空＝交給我本人" label="沒指定收件人的信交給哪個視窗" @change="v => act('bridge-unaddressed', v)"></asn-text>
            <template v-if="st.bridge.unaddressedMissing" #under>
              <asn-note data-unaddressed-note>現在沒有叫「{{ st.bridge.unaddressedTo }}」的夥伴開著，信會先交給你本人。</asn-note>
            </template>
          </asn-setting-row>
          <div class="asn-sec-line" v-if="(!st.bridge.running && st.bridge.legacy) || (st.bridge.legacy && st.bridge.takeoverAllowed) || st.bridge.error">
            <small v-if="!st.bridge.running && st.bridge.legacy">這台的收發信功能目前由舊版收發信小程式負責。</small>
            <template v-if="st.bridge.legacy && st.bridge.takeoverAllowed">
              <asn-button v-if="!st.bridge.confirm" :disabled="st.bridge.busy" @click="act('bridge-takeover')">改由 ASN 負責</asn-button>
              <asn-confirm v-else text="要停掉舊版收發信小程式，改由 ASN 負責嗎？" yes="確定" no="取消" :busy="!!st.bridge.busy" @yes="act('bridge-takeover-yes')" @no="act('bridge-takeover-no')"></asn-confirm>
            </template>
            <small v-if="st.bridge.error">{{ st.bridge.error }}</small>
          </div>
        </asn-setting-section>
      </div>
      <template v-if="catKey === 'update'">
        <asn-update-panel :items="updateList" :layout="updateLayout" :auto-check="st.autoCheck" :checking="st.upd.checking" :busy="st.upd.installing" :status="st.upd.status" @toggle="on => act('autoCheck', on)" @check="act('check-update')" :reload="updateReload" :play="st.play" @open-play="act('open-play')"></asn-update-panel>
        <asn-release-log :log="st.log || []" :note="st.logNote" :retry="!!st.logRetry" :layout="updateLayout" @retry="act('releases-retry')"></asn-release-log>
      </template>
      <template v-if="catKey === 'collab'">
        <asn-collab-panel v-if="hostReady()" :screen="screen"></asn-collab-panel>
      </template>
      <template v-if="catKey === 'about'">
        <asn-about-panel :about="about" :version="st.version" :layout="aboutLayout" :show-log-viewer="aboutLogViewer" :show-log-share="aboutLogShare" :log-msg="st.uiLogMsg" @open-link="url => act('open-link', url)" @open-update="act('open-update')" @open-guide="act('open-guide')" @open-log="act('open-ui-log')" @share-log="act('share-ui-log')"></asn-about-panel>
      </template>
      <takeover-dialog v-if="st.taskMgr && st.taskMgr.takeover" v-bind="st.taskMgr.takeover" :layout="panelLayout" @busy="setTakeoverBusy" @close="act('tm-cancel')"></takeover-dialog>
      <asn-forget-confirm v-if="forgetBox" :box="forgetBox" :cancel="KNOWN.forgetCancel" :layout="panelLayout" @yes="forget.yes" @no="forget.no"></asn-forget-confirm>
    </div>`,
}
