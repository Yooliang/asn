import { TIMED_OUT } from '../notice/plain-errors.mjs'
import { createEventHub } from './event-hub.mjs'
import { createCoreTimers } from './core-timers.mjs'
import { sinceMs } from './paced-query.mjs'
import { fitSave } from './fit-save.mjs'
import { isAvatarDataUrl, partnerAvatarKey } from '../avatar/avatar.mjs'
import { renamedInfo } from '../partner/rename.mjs'
import { asnByNode, asnLastByNode, cloudOnlineNodes, cloudStateByNode, markOnTask } from '../device/presence.mjs'
import { deviceNameOf, nodeNamesOf, nodeFactsOf, nodeKindsOf, nodeOrderOf, sameNameLabels, unnamedLabelOf, withDeviceLabels } from '../device/device-known.mjs'
import { WAKE_ENGINES, cloudSlashRefusal, partnerEngine } from '../partner/partner-ops.mjs'
import { coalesced, overlayLocal } from '../partner/local-status.mjs'
import { overlayPresence } from '../partner/presence-status.mjs'
import { isProcessName, archivedKeysOf, buildFriends, cleanPsm, expectsReplyTo, isAsnWindow, markTwins, mergeFriends, withoutCloudNode } from '../roster/roster.mjs'
import { friendId, isPartnerId, readSavedArchive } from '../partner-id.mjs'
import { createContextWatch } from '../account/context-usage.mjs'
import { announcesLogin } from '../partner/partner-status.mjs'
import { routeMail, stubFriend } from '../partner/routing.mjs'
import { NOTICE_ID, isLegacyNoticeFriend, isMergedAway, isNoticeFriend, isNoticeKind, isSystemNotice, noticeFriend } from '../notice/notice.mjs'
import { hasNudge, hueOf, initial, plain, stripNudge, stripReplyHead, unwrapShell } from '../chat/text.mjs'
import { friendlySendError } from '../partner/display-only.mjs'
import { createNoticeReads } from '../notice/notice-read.mjs'
import { notify, messageText } from '../notice/notify.mjs'
import { noticePeer } from '../notice/toast-notify.mjs'
import { loginNotices } from '../notice/login-notices.mjs'
import { quietTally } from '../chat/quiet-tally.mjs'
import { clipRecordLine, recordRow, recordSink } from '../notice/notify-sinks.mjs'
import { cutText } from './value.mjs'
import { pickMailTransport } from './transport-contract.mjs'
import { takeChatNote } from '../chat/chat-note.mjs'
import { createHandedMail } from './handed-mail.mjs'
import { noticeOf, expiresAt, fileMimeOf, friendlyPhotoError, normalizePhotos, stripPhotoLines, withFileName } from '../photo/photo.mjs'
import { applyStatusRow, chunkIds, collectPollIds, pollEveryMs } from '../chat/sent-status.mjs'
import { createSendOrder } from '../chat/send-order.mjs'
import { lastTrafficAt } from '../roster/recent.mjs'
import { withoutQuote } from '../chat/reply-quote.mjs'
import { OLDER_PAGE, firstHistory, firstTalkAt, hiddenStep, historySince, historyUnsupported, judgeOlder, lastTalkAt, mergeHistory, mergeMine, olderBeforeIso, olderCursor, untilIdle } from '../chat/history.mjs'
import { READ_DEBOUNCE_MS, batchOf, cleanMarks, createCounted, lastIncomingAt, readKey, readSyncSignedOut, readSyncUnsupported, savedUnread, unreadAfter } from '../chat/read-sync.mjs'
import { connReason } from './conn-reason.mjs'
import { createHistoryRetry } from './history-retry.mjs'
import { restoredFriendOf, savedFriendOf } from './saved-friend.mjs'

export const MAX_BODY = 20000
const LOG_KEEP = 2000
export const SAVE_BUDGET = 6_000_000
export const LOG_KEEP_MIN = 50
const byteLength = s => new TextEncoder().encode(s).length
const sameUnnumbered = (a, b) => a.length === b.length && a.every((s, i) => s.node === b[i]?.node && s.name === b[i]?.name)
export const NARROW_VIEW_BASE = 40
export const VIEW_BASE = 200
const STATUS_POLL_MS = 15_000
const STATUS_MIN_GAP_MS = 10_000
const STATUS_FORCE_WHY = new Set(['startup', 'send', 'resume', 'force'])
export const statusEvery = (age, pace) => { const ms = pollEveryMs(age); return ms > STATUS_POLL_MS ? (pace?.floor(ms) ?? ms) : ms }
const HISTORY_MIN_GAP_MS = 20_000
const STEP_MS = 60_000

function withTimeout(p, ms, what) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} ${TIMED_OUT}`)), ms)
    Promise.resolve(p).then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}
const ACK_CHUNK = 100
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ITEM_RETRY_MAX = 3
export const INBOX_PAGE = 50
export const SPOOL_QUIET_OVER = 3
export const BACKLOG_READ_WAIT_MS = 5_000
export const PHONE_BACKLOG_AFTER_MS = 5 * 60_000

export const keepsOfflineForWake = f => Boolean(f?.partnerId) && f.archived !== true && WAKE_ENGINES.includes(partnerEngine(f))

export class AsnCore {
  #lastStatusAt = null
  #unnumberedOffline = []
  #polledAt = new Map()
  #badAvatars = new Map()
  #historyFrom = new Map()
  #onVisible = null
  #counted = createCounted()
  #noticeReads = createNoticeReads({ marks: () => this.readMarks, dirty: () => this.readDirty, queue: () => { this.#scheduleReadSync(); this.#scheduleSave() }, moved: () => { this.#scheduleSave(); this.emit('state') } })
  unsent = null
  constructor({ transport, store, selfNode, windowName, isChatVisible = async () => false, isChatWatched = isChatVisible, isActive = () => typeof document === 'undefined' || document.visibilityState !== 'hidden', now = () => Date.now(), log = () => {}, pollMs = 120_000, rosterMs = 60_000, localMs = 2_000, soonGapMs = 1_000, statusPollMs = STATUS_POLL_MS, aliases = [], removedNodes = () => [], backlogAfterMs = 0, stepMs = STEP_MS, hub = null, screen = null, network = null, listPace = null, mailRests = null, saveLimit = { size: byteLength, max: SAVE_BUDGET } }) {
    const guarded = pickMailTransport(transport)
    for (const k of ['list', 'inbox', 'ack', 'sentStatus', 'avatar', 'partnerAvatar', 'history', 'readSync', 'localWindows']) {
      if (typeof transport[k] === 'function') guarded[k] = (...a) => withTimeout(transport[k](...a), k === 'inbox' || k === 'ack' ? stepMs * 2 : k === 'localWindows' ? Math.min(stepMs, 3_000) : stepMs, k)
    }
    Object.assign(this, { listPace, removedNodes, backlogAfterMs, aliases: new Set(aliases), transport: guarded, store, selfNode, windowName, isChatVisible, isChatWatched, isActive, now, log, pollMs, rosterMs, localMs, statusPollMs, stepMs, saveLimit })
    this.localSeen = new Set()
    this.localUnlisted = new Set()
    this.cwdOf = new Map()
    this.refreshRosterSoon = coalesced(() => this.refreshRoster(), soonGapMs)
    this.friends = new Map()
    this.logs = new Map()
    this.seen = new Set()
    this.nodeOrder = []
    this.nodeFacts = {}
    this.nodeNames = {}
    this.nodeKinds = {}
    this.asn = {}; this.asnLast = {}; this.cloudOnline = []; this.cloudState = {}
    this.avatars = new Map()
    this.conn = 'connecting'
    this.connWhy = ''
    this.itemFails = new Map()
    this.rosterLoaded = false
    Object.assign(this, { listAsked: 0, listAnswered: 0, listRead: false, archivedKeys: new Set(), listFails: 0, listFailWhy: '', inboxOk: false, inboxFails: 0 })
    this.unnumbered = []
    this.contextWatch = createContextWatch()
    this.hub = hub ?? createEventHub({ log: m => this.log(m), warn: m => console.warn('[ASN]', m) })
    this.presence = null
    this.timers = []
    this.paced = createCoreTimers({ screen, network, listPace, mailRests, now, refreshList: () => this.refreshRoster(), pullInbox: () => this.pull('poll'), syncReads: () => this.syncReads(), failing: () => this.conn === 'off', firstListFails: () => (this.rosterLoaded ? 0 : this.listFails), inboxFails: () => this.inboxFails, readsDue: () => this.#readsDue(), rosterMs, pollMs: this.pollMs })
    this.pulling = this.again = false; this.handed = createHandedMail()
    this.statusPulling = false
    this.statusAgain = false
    this.saveTimer = null
    this.historyAt = new Map()
    this.historyOff = false
    this.historyBusy = new Map()
    this.historyRetry = createHistoryRetry({ run: id => this.syncHistory(id, { force: true }) })
    this.readMarks = {}
    this.readDirty = {}
    this.readOff = false
    this.readTimer = null
    this.readBusy = false
    this.readSynced = false
    this.olderBusy = new Set()
    this.olderDone = new Set()
    this.viewBase = VIEW_BASE
    this.olderExtra = new Map()
  }

  on(evt, fn) { this.hub.subscribe(evt, fn); return this }
  emit(evt, arg) { this.hub.emit(evt, arg) }
  ready() { return this.hub.ready() }   // 已訂閱的 Rust 事件都註冊完（取代以前的 await listen(...)）

  // ---------- 啟動／停止 ----------
  async start() {
    const saved = await withTimeout(this.store.load(), this.stepMs, 'load').catch(e => { this.log(`load failed: ${e.message}`); return null })
    // 本機存檔：新格式（好友與往來記錄的鍵是「節點/代號」）照收；舊格式（鍵是「節點/名字」）的好友帶有夥伴代號就搬成新格式、往來記錄一併改鍵，
    // 沒有代號的才丟並寫記錄（#2729：以前整筆丟掉，升級後手機名單只剩開著的夥伴）。讀到壞資料也不當掉
    const { friends: currentFriends, logs: savedLogs, moved, dropped, droppedLogs } = readSavedArchive(saved)
    if (moved > 0) this.log(`save: 把 ${moved} 筆舊格式的好友存檔搬成新格式（鍵改成節點/代號，往來記錄一併改鍵）`)
    if (dropped > 0 || droppedLogs > 0) this.log(`save: 丟掉 ${dropped} 筆沒有夥伴代號（或已併進別處）的舊格式好友存檔、${droppedLogs} 份對不到好友的往來記錄`)
    for (const f of currentFriends) if (f.localArchived !== true) this.friends.set(f.id, this.#decorate({ historyTo: lastTalkAt(savedLogs.get(f.id)), ...restoredFriendOf(f), psm: cleanPsm(f.psm, f.node), status: 'offline', unread: savedUnread(f), waiting: false, replyTo: null }))
    for (const [id, l] of savedLogs) { this.logs.set(id, l); this.#talked(id) }
    if (moved > 0) this.#scheduleSave()
    { const nf = this.friends.get(NOTICE_ID); if (nf) nf.status = 'none' }
    this.unsent?.restore(saved?.unsent)
    this.readDirty = cleanMarks(saved?.readDirty)
    this.#counted.restore(saved?.counted)
    this.emit('state')
    await this.refreshRoster()
    await this.pull('startup')
    await this.refreshSentStatus('startup')
    this.timers.push(...this.paced.start(this.rosterMs, this.pollMs))   // 名單、收信
    // 這台電腦的視窗直接讀本機狀態（沒有 localWindows 的平台＝手機，不啟動）
    if (typeof this.transport.localWindows === 'function' && this.localMs > 0) this.timers.push(setInterval(() => void this.refreshLocal(), this.localMs))
    this.timers.push(setInterval(() => void this.refreshSentStatus('poll'), this.statusPollMs))
    // 回到前景（分頁重新可見）補查一次
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !this.#onVisible) {
      this.#onVisible = () => { if (document.visibilityState === 'visible') void this.resumeSentStatus() }
      document.addEventListener('visibilitychange', this.#onVisible)
    }
  }
  /** 回到前景：強制補查一次寄出狀態（不受最小間隔限制） */
  resumeSentStatus() { return this.refreshSentStatus('resume') }
  // 後台查不到這位（封存回 not_found）：從本機名單拿掉。往來記錄留著（記憶體與存檔），名單又列出它或它又寄信來就接回
  forgetFriend(friend) {
    if (!this.friends.delete(friend?.id)) return false
    this.#scheduleSave()
    this.emit('state')
    return true
  }
  // 改名後就地換名：記下舊名（改名前寄來的回信還要收）、立刻通知畫面、重抓名單（自己的視窗名要從名單濾掉）。不重載頁面
  setWindowName(name) {
    const r = renamedInfo({ window_name: this.windowName, old_names: [...this.aliases] }, name)
    this.windowName = r.window_name
    this.aliases = new Set(r.old_names)
    this.emit('state')
    void this.refreshRoster()
  }
  async stop() {
    this.timers.forEach(clearInterval); this.timers = []; this.paced.stop(); this.historyRetry.stop()
    if (this.#onVisible && typeof document !== 'undefined') { document.removeEventListener('visibilitychange', this.#onVisible); this.#onVisible = null }
    await this.flush()
  }

  async refreshRoster() {
    this.paced.list.mark(); let members
    const asked = ++this.listAsked
    try { members = (await this.transport.list())?.members; this.#setConn('on') }
    catch (e) { this.log(`list failed: ${e.message}`); this.listRead = false; this.listFailed = true; this.listFails++; this.listFailWhy = connReason(e); markOnTask(this.friends.values(), []); this.#setConn('off', this.listFailWhy); this.emit('state'); return }
    const locals = await this.#readLocal()
    this.nodeOrder = nodeOrderOf(members)
    this.asn = asnByNode(members); this.asnLast = asnLastByNode(members); this.cloudOnline = cloudOnlineNodes(members); this.cloudState = cloudStateByNode(members)
    this.nodeNames = nodeNamesOf(members)
    this.nodeFacts = nodeFactsOf(members)
    this.nodeKinds = nodeKindsOf(members)
    const skipped = []
    const skippedOffline = []
    const live = buildFriends(members, { selfNode: this.selfNode, selfName: this.windowName }, skipped, skippedOffline)
    this.#noteUnnumbered(skipped)
    this.#noteUnnumberedOffline(skippedOffline)
    const prev = new Map([...this.friends].map(([id, f]) => [id, f.status === 'offline' ? f.status : f.backendStatus ?? f.status]))
    const known = [...this.friends.values()].filter(f => !isNoticeFriend(f) && !isMergedAway(f) && (this.logs.has(f.id) || f.known || keepsOfflineForWake(f)) && !(f.entryKind === 'process' || isProcessName(f.agent)))
    const merged = markOnTask(mergeFriends(known, live, this.archivedKeys = archivedKeysOf(members)), members)
    const next = new Map(), cameOn = []
    for (const m of merged) {
      const old = this.friends.get(m.id)
      const f = this.#decorate({ unread: 0, waiting: false, replyTo: null, ...withoutCloudNode(old ?? {}), ...m, backendStatus: m.status, backendNeedsInput: m.needsInput === true, stateEntry: m.stateEntry ?? null, contextPct: m.status === 'offline' ? null : (m.contextPct ?? null), modLoaded: m.modLoaded ?? null, deviceMod: m.deviceMod ?? null, elevated: m.elevated === true })
      next.set(m.id, f)
      if (this.rosterLoaded && !isAsnWindow(f) && announcesLogin(prev.get(m.id), f.status)) cameOn.push(f)
    }
    if (cameOn.length) queueMicrotask(() => { for (const n of loginNotices(cameOn)) this.emit('notify', n) })
    for (const f of this.friends.values()) if (isNoticeFriend(f) || isMergedAway(f)) next.set(f.id, f)
    this.friends = next
    const labels = sameNameLabels(this.nodeNames, { friends: [...next.values()], nodeKinds: this.nodeKinds, selfNode: this.selfNode, removed: this.removedNodes() })
    markTwins([...next.values()], node => labels[node] ?? this.#deviceName(node))
    for (const a of this.contextWatch.update([...next.values()].filter(f => !isAsnWindow(f)))) {
      const f = next.get(a.id)
      queueMicrotask(() => this.emit('notify', { kind: 'context', friend: f, line: messageText('context_near_full', { peer: noticePeer(f), pct: a.pct }), pct: a.pct, toast: true }))
    }
    this.cwdOf = new Map(live.map(l => [l.id, '']))
    for (const m of Array.isArray(members) ? members : []) for (const a of Array.isArray(m?.agents) ? m.agents : []) if (a && a.cwd_label && friendId(m.id, a.partner_id)) this.cwdOf.set(friendId(m.id, a.partner_id), String(a.cwd_label))
    this.#applyPresence(false)
    this.#applyLocal(locals, true)
    this.rosterLoaded = true
    Object.assign(this, { listAnswered: asked, listRead: Array.isArray(members) && members.length > 0 })
    this.#mergeLegacyNotice()
    this.emit('state')
    void this.syncReads()
    await this.#syncAvatars(members)
  }

  setPresence(p) { this.presence = p; this.#applyPresence() }
  #applyPresence(emit = true) { const next = overlayPresence(this.friends, this.selfNode, this.presence); if (!next) return; this.friends = next; if (emit) this.emit('state') }
  async refreshLocal() { this.#applyLocal(await this.#readLocal()) }
  async #readLocal() { try { return await this.transport.localWindows?.() } catch (e) { const why = String(e?.message ?? e); if (why !== this.localErr) this.log(`localWindows failed: ${this.localErr = why}`) } }
  #applyLocal(locals, quiet = false) {
    if (locals === undefined) return; const next = overlayLocal(this.friends, this.selfNode, locals, this.cwdOf, this.localSeen)
    const names = (Array.isArray(locals) ? locals : []).map(w => w?.name).filter(n => typeof n === 'string' && n)
    for (const n of names) this.localSeen.add(n)
    for (const w of Array.isArray(locals) ? locals : []) if (isPartnerId(w?.partner_id)) this.localSeen.add(w.partner_id)
    this.#noteUnlisted(names, quiet)
    if (!next) return
    this.friends = next
    if (!quiet) this.emit('state')
  }

  // 本機出現名單上沒有的名字（剛開的視窗、剛改的名字）：馬上重拉名單，不等下一輪。同一個名字只催一次
  // （有些本機視窗本來就不上名單，每 2 秒催一次會一直拉）；剛拉完名單那一次（quiet）只記下，不催。
  // 「名單上有」只算名單給的值不是離線的列：離線的歷史列（名單已經沒有它）不算，用舊名重開才會催
  #noteUnlisted(names, justPulled) {
    const listed = new Set([...this.friends.values()].filter(f => f.node === this.selfNode && (f.backendStatus ?? f.status) !== 'offline').map(f => f.agent ?? f.nick))
    const unlisted = names.filter(n => !listed.has(n))
    const fresh = unlisted.some(n => !this.localUnlisted.has(n))
    this.localUnlisted = new Set(unlisted)
    if (fresh && !justPulled) this.refreshRosterSoon()
  }

  #sameAccountNode(node) {
    if (!this.rosterLoaded && !this.nodeOrder.length) return node === this.selfNode
    return node === this.selfNode || this.nodeOrder.includes(node)
  }
  #deviceNameOf(m) {
    const own = typeof m.sender_device === 'string' ? cutText(m.sender_device.replace(/[\u0000-\u001f\u007f]/g, ' ').trim(), 60) : ''
    if (own) return own
    return deviceNameOf(m.from_node, { nodeNames: this.nodeNames, friends: [...this.friends.values()] }) || unnamedLabelOf(m.from_node, { friends: [...this.friends.values()] })
  }
  #mergeLegacyNotice() {
    const olds = [...this.friends.values()].filter(f => isLegacyNoticeFriend(f) && !isMergedAway(f) && this.#sameAccountNode(f.node))
    if (!olds.length) return
    let to = this.friends.get(NOTICE_ID)
    if (!to) { to = this.#decorate({ ...noticeFriend(), unread: 0, waiting: false, replyTo: null }); this.friends.set(NOTICE_ID, to) }
    const seenIds = new Set()
    const merged = [this.logs.get(NOTICE_ID) ?? [], ...olds.map(o => this.logs.get(o.id) ?? [])].flat()
      .filter(m => { if (!m.id) return true; if (seenIds.has(m.id)) return false; seenIds.add(m.id); return true })
      .map((m, i) => [m, i]).sort((a, b) => (a[0].t ?? 0) - (b[0].t ?? 0) || a[1] - b[1]).map(x => x[0])
    this.logs.set(NOTICE_ID, merged)
    for (const o of olds) {
      to.unread = (to.unread || 0) + (o.unread || 0)
      to.lastAt = Math.max(to.lastAt ?? 0, o.lastAt ?? 0)
      this.friends.set(o.id, { ...o, mergedInto: NOTICE_ID, unread: 0 })   // 原始記錄（this.logs 裡舊鍵）原樣保留
    }
    this.#scheduleSave()
  }

  // 名單上沒有夥伴代號的條目（在線的）：不列成好友，也不能對話。記下有幾位、是誰（只進記錄），畫面提示「有幾位暫時還沒有編號」，
  // 後台補上代號後下一輪名單就會出現。改名不再需要搬資料：好友的鍵是代號，改名不換鍵。
  #noteUnnumbered(skipped) {
    const same = sameUnnumbered(skipped, this.unnumbered)
    this.unnumbered = skipped
    if (!same && skipped.length) this.log(`roster: ${skipped.length} 位夥伴沒有編號，先不列入名單：${skipped.map(s => `${s.name}（${s.node}）`).join('、')}`)
  }

  // 離線、名單上卻沒有夥伴代號的條目：一樣不列成好友（沒有代號沒辦法對話與喚醒），但不能無聲消失（#2729）——記一筆，同一批只記一次；
  // 畫面不提示（離線的沒有人能為它做什麼），後台補上代號後下一輪名單就會出現。最多列前 10 位名字，免得一長串。
  #noteUnnumberedOffline(skipped) {
    if (sameUnnumbered(skipped, this.#unnumberedOffline)) return
    this.#unnumberedOffline = skipped
    if (skipped.length) this.log(`roster: ${skipped.length} 位離線夥伴沒有編號，沒有列入名單：${skipped.slice(0, 10).map(s => `${s.name}（${s.node}）`).join('、')}${skipped.length > 10 ? '…' : ''}`)
  }

  // ---------- 設備大頭貼 ----------
  // 名單每個節點帶 avatar_updated_at（沒上傳＝空）；時間跟快取不同才去取圖，不再上傳了就清掉。收到的圖一律驗格式（外部資料）。
  // 夥伴自己換的頭像（#446）：名單的每位夥伴（在線與離線）也帶 avatar_updated_at 與 partner_id，圖放在同一張表，鍵是 'p:<夥伴編號>'（改名不會斷）。
  // 舊後台沒有這個欄位＝沒有夥伴頭像；沒有 partnerAvatar 通道的舊傳輸層略過夥伴這一層。
  async #syncAvatars(members) {
    if (!this.transport.avatar) return
    const want = new Map()   // 鍵 → [更新時間, 取圖的函式]
    for (const m of Array.isArray(members) ? members : []) {
      if (typeof m?.id === 'string' && typeof m.avatar_updated_at === 'string' && m.avatar_updated_at) want.set(m.id, [m.avatar_updated_at, () => this.transport.avatar(m.id)])
      if (!this.transport.partnerAvatar) continue
      for (const a of [m?.agents, m?.offline_agents, m?.archived_agents].flatMap(l => (Array.isArray(l) ? l : []))) {
        if (isPartnerId(a?.partner_id) && typeof a.avatar_updated_at === 'string' && a.avatar_updated_at) {
          want.set(partnerAvatarKey(a.partner_id), [a.avatar_updated_at, () => this.transport.partnerAvatar(a.partner_id)])
        }
      }
    }
    let changed = false
    for (const key of [...this.avatars.keys()]) if (!want.has(key)) { this.avatars.delete(key); changed = true }
    for (const key of [...this.#badAvatars.keys()]) if (!want.has(key)) this.#badAvatars.delete(key)
    for (const [key, [at, fetchOne]] of want) {
      if (this.avatars.get(key)?.at === at || this.#badAvatars.get(key) === at) continue
      try {
        const r = await fetchOne()
        if (isAvatarDataUrl(r?.avatar)) { this.avatars.set(key, { at, data: r.avatar }); this.#badAvatars.delete(key); changed = true }
        else if (typeof r?.avatar === 'string') { this.#badAvatars.set(key, at); this.log(`avatar ${key}: 格式不合，略過`) }
      } catch (e) { this.log(`avatar ${key} failed: ${e.message}`) }
    }
    if (changed) this.emit('avatars')
  }
  avatarMap() { return Object.fromEntries([...this.avatars].map(([n, e]) => [n, e.data])) }

  // 上傳／移除本機設備的大頭貼（null＝移除，改回自動產生）。成功後直接更新本機快取，不等下一輪名單
  async setSelfAvatar(dataUrl) {
    if (!this.transport.setAvatar) return { ok: false, error: '這個版本不支援大頭貼' }
    if (dataUrl !== null && !isAvatarDataUrl(dataUrl)) return { ok: false, error: '大頭貼格式不對' }
    try {
      const r = await this.transport.setAvatar(dataUrl)
      if (dataUrl === null) this.avatars.delete(this.selfNode)
      else this.avatars.set(this.selfNode, { at: String(r?.avatar_updated_at ?? this.now()), data: dataUrl })
      this.emit('avatars')
      return { ok: true }
    } catch (e) { return { ok: false, error: e.message } }
  }

  #setConn(c, why = '') { if (c === 'on' && this.conn === 'off') this.readSynced = false; if (c === 'on') this.paced.reached(); if (this.conn !== c || this.connWhy !== why) { this.conn = c; this.connWhy = c === 'off' ? why : ''; this.emit('state') } }
  #decorate(f) { return { ...f, hue: hueOf(f.id), dp: initial(f.nick) } }

  async #readInbox() { this.again = false; const got = await this.transport.inbox(); this.inboxOk = true; this.#setConn('on'); return got }

  async pull(why = 'poll', given = null) {
    const forMe = m => m.to_agent === this.windowName || this.aliases.has(m.to_agent)
    if (given) this.handed.add(given)
    if (!given || given.some(m => !forMe(m))) this.again = true
    if (this.pulling) return
    const done = new Set(), tally = quietTally({ log: s => this.log(s), show: n => this.emit('notify', n) })
    this.pulling = true; if (!given) this.paced.inbox.mark()
    try {
      while (this.again || this.handed.waiting()) {
        const { messages = [] } = this.handed.take() ?? (await this.#readInbox()) ?? {}
        const ids = []; let itemErr = null
        const backlog = m => m?.spooled === true || (this.backlogAfterMs > 0 && this.now() - (Date.parse(m?.created_at) || this.now()) > this.backlogAfterMs)
        const fresh = messages.filter(m => backlog(m) && forMe(m) && !this.seen.has(m.id))
        if (this.backlogAfterMs > 0 && fresh.length) await withTimeout(this.syncReads(true), Math.min(this.stepMs, BACKLOG_READ_WAIT_MS), 'readSync').catch(e => this.log(`read_sync skipped: ${e.message}`))
        const quiet = tally.started() || fresh.length > SPOOL_QUIET_OVER
        for (const m of messages) {
          if (!forMe(m)) continue
          try {
            if (!this.seen.has(m.id) && !done.has(m.id) && !this.handed.again(m)) {
              this.seen.add(m.id)
              if (!takeChatNote(m, { friends: this.friends, logOf: id => this.#log(id), changed: id => { this.#scheduleSave(); this.emit('log', id) }, log: s => this.log(s), now: () => this.now() })) {
                const q = quiet && backlog(m)
                const f = await this.#incoming(m, { quiet: q || m.shared === true })
                if (q && m.shared !== true) tally.add(f)
              }
            }
            this.itemFails.delete(m.id)
            ids.push(m.id)
          } catch (e) {
            // 一封信處理失敗不能擋住後面的信：記下、跳過；同一封連續失敗 ITEM_RETRY_MAX 次就放棄它（照常 ack，免得每輪都卡在同一封）
            itemErr = e
            const n = (this.itemFails.get(m.id) ?? 0) + 1
            this.itemFails.set(m.id, n)
            this.seen.delete(m.id)
            this.log(`pull item failed (${String(m.id).slice(0, 8)} #${n}): ${e.message}`)
            if (n >= ITEM_RETRY_MAX) {
              this.itemFails.delete(m.id); this.seen.add(m.id); ids.push(m.id); this.log(`pull item dropped (${String(m.id).slice(0, 8)})`)
              try { const r = routeMail(this.friends, m); if (this.friends.has(r.id)) notify('mail_unshown', {}, this.#recordCtx(r.id)) } catch (err) { this.log(`pull item drop note failed (${String(m.id).slice(0, 8)}): ${err.message}`) }
            }
          }
        }
        if (ids.length) {
          await this.flush()
          const bad = ids.filter(i => !UUID_RE.test(String(i)))
          if (bad.length) { this.log(`ack skipped ${bad.length} bad id(s): ${bad.slice(0, 3).map(i => String(i).slice(0, 12)).join(',')}`); ids.splice(0, ids.length, ...ids.filter(i => UUID_RE.test(String(i)))) }
          for (let i = 0; i < ids.length; i += ACK_CHUNK) await this.transport.ack(ids.slice(i, i + ACK_CHUNK))
          ids.forEach(i => { this.seen.delete(i); this.#counted.drop(i) }); this.handed.settled(ids)
        }
        if (messages.length >= INBOX_PAGE && ids.some(i => !done.has(i))) this.again = true
        ids.forEach(i => done.add(i))
        if (itemErr) this.#setConn('off', '有信件處理失敗（已跳過，詳見記錄）')
      }
      if (!given) this.inboxFails = 0
    } catch (e) { this.log(`pull failed (${why}): ${e.message}`); const had = this.inboxOk; this.inboxOk = false; this.inboxFails++; this.#setConn('off', connReason(e)); if (had) this.emit('state') } finally { tally.flush(); this.pulling = false }
    void this.refreshSentStatus(why)
  }

  // quiet：照常記進對話、算未讀，只是不跳提示（代收舊信一次很多時由 pull 合成一則）。回這封信落在哪位夥伴
  async #incoming(m, { quiet = false } = {}) {
    const asNotice = isSystemNotice(m, { sameAccount: typeof m.from_owner === 'boolean' ? m.from_owner : this.#sameAccountNode(m.from_node) })   // 後台有帶 from_owner 就用它，舊後台才看名單
    const cmdChat = asNotice ? this.#commandChatOf(m.reply_to) : null
    const routed = cmdChat ? { id: cmdChat } : asNotice ? { id: NOTICE_ID } : routeMail(this.friends, m)   // 系統通知（#848）：不建聯絡人，全部進固定的「通知」對話
    // 信上沒有寄件夥伴代號（後台認不出是哪一位）：不拿名字猜，收進「通知」，並留一行說明（不靜默吞掉）
    const orphan = !asNotice && !routed.id
    const r = orphan ? { ...routed, id: NOTICE_ID } : routed
    const inNotice = (asNotice && !cmdChat) || orphan
    let f = this.friends.get(r.id)
    if (!f) { f = this.#decorate({ ...(r.id === NOTICE_ID ? noticeFriend() : stubFriend(r)), unread: 0, waiting: false, replyTo: null }); this.friends.set(r.id, f) }
    f.known = true
    if (!cmdChat) f.waiting = false
    const t = Date.parse(m.created_at) || this.now()
    const lg = this.#log(r.id)
    const counted = this.#counted.has(m.id)
    if (orphan && !counted) notify('mail_orphan', { peer: plain(String(m.from_agent ?? '').slice(0, 60) || '不明寄件人') }, this.#recordCtx(r.id, { t }))
    const body = stripReplyHead(unwrapShell(m.body))
    const nudge = hasNudge(body)
    const photos = normalizePhotos(m.attachments)
    const text = stripPhotoLines(stripNudge(body), photos.length)
    const shown = Boolean(text) || photos.length > 0
    const rid = m.fanout_id ?? m.id
    const dup = lg.some(x => x.id === rid || x.id === m.id || x.rid === rid)
    if (shown && !nudge && !dup && m.unaddressed === true) notify('mail_unaddressed', { peer: plain(f.nick) }, this.#recordCtx(r.id, { t }))
    let row = null
    if (shown && cmdChat) { if (!dup) notify('command_reply', { text }, this.#recordCtx(r.id, { rid, t })); f.lastAt = t }
    else if (shown) { row = { k: 'them', text, t, id: rid, ...(typeof m.reply_to === 'string' && m.reply_to ? { re: m.reply_to } : {}), ...(inNotice ? { dev: this.#deviceNameOf(m), ...(isNoticeKind(m.kind) ? { kind: m.kind.slice(0, 64) } : {}), ...(typeof m.from_node === 'string' && m.from_node ? { node: m.from_node.slice(0, 64) } : {}), ...(isPartnerId(m.about_partner_id) ? { about: m.about_partner_id } : {}) } : {}), ...(photos.length ? { photos } : {}) }; if (!dup) lg.push(row); f.lastAt = Math.max(f.lastAt ?? 0, t); f.replyTo = m.id; if (f.localArchived) { f.localArchived = false; f.archived = false } }
    if (t < (this.#historyFrom.get(r.id) ?? -Infinity)) { f.historyTo = Math.min(t, f.historyTo ?? t); this.historyAt.delete(r.id) }
    if (m.reply_to) this.#markReplied(m.reply_to, typeof m.created_at === 'string' ? m.created_at : new Date(t).toISOString())
    const ask = how => withTimeout(this[how](r.id, m.kind), this.stepMs, how).catch(() => false)
    const visible = await ask('isChatWatched')
    const shake = nudge && (visible || await ask('isChatVisible'))
    f = this.friends.get(r.id) ?? f
    const inNotices = isNoticeFriend(f)
    const already = inNotices ? this.#noticeReads.has(t) : (this.readMarks[readKey(f) ?? ''] ?? 0) >= t
    if (inNotices && row && (visible || already)) row.seen = true
    if (nudge) {
      if (!dup) notify('nudge_in', { peer: plain(f.nick) }, this.#recordCtx(r.id, { nudge: true, rid, t }))
      if (!shown && !visible && !already && !counted) f.unread++
    }
    if (shown && !cmdChat && !visible && !already && !counted) f.unread++
    this.#counted.add(m.id)
    if (!cmdChat && (shown || nudge) && f.archived === true) this.refreshRosterSoon()
    if (visible && (shown || nudge)) { if (inNotices) this.#noticeReads.note([t]); else this.#advanceRead(r.id) }
    this.#scheduleSave()
    this.emit('state')
    this.emit('log', r.id)
    if (already && !visible) { if (quiet) return null }
    else if (shown && !quiet && !counted) this.emit('notify', { kind: 'msg', friend: f, line: text ? plain(withoutQuote(text), { ai: true }) : noticeOf(photos), sound: 'msg', toast: !visible, hasFile: photos.some(a => a.kind === 'file'), at: t, mine: m.from_node === this.selfNode })
    if (nudge && !quiet && !counted && !(already && !visible)) this.emit('notify', { kind: 'nudge', friend: f, line: messageText('nudge_in_toast', { peer: noticePeer(f) }), sound: 'nudge', toast: !visible, shake })
    if (typeof m.fanout_id === 'string') void this.syncHistory(r.id, { force: true })
    return counted ? null : f
  }

  #inOrder = createSendOrder()
  async send(id, raw, opts = {}) {
    const voice = opts?.voice === true
    let f = this.friends.get(id)
    const text = String(raw ?? '').trim()
    if (!f || !text) return { ok: false, error: '沒有內容或找不到好友' }
    if (isNoticeFriend(f)) return { ok: false, error: '「通知」對話不能回信' }
    if (text.length > MAX_BODY) return { ok: false, error: `內文超過 ${MAX_BODY} 字` }
    if (cloudSlashRefusal(f, text)) return { ok: false, error: cloudSlashRefusal(f, text) }
    const payload = { to_node: f.node, to_agent: f.agent || undefined, body: text, reply_to: f.replyTo || undefined, from_agent: this.windowName, expects_reply: expectsReplyTo(f), ...this.#personFlag(f), ...(voice ? { voice: true } : {}), ...(opts?.clientId ? { client_id: opts.clientId } : {}) }
    let sent
    try { sent = await this.#inOrder(id, () => this.transport.send(payload)) } catch (e) { return opts?.keep === true ? { ok: false, error: e.message } : this.#fail(id, e) }
    const mid = typeof sent?.id === 'string' ? sent.id : null
    opts?.sent?.(mid ?? undefined)
    this.#pushMine(id, { k: 'me', text, t: this.now(), ...(mid ? { id: mid } : {}), ...(voice ? { voice: true } : {}) })
    this.#talked(id)
    f = this.friends.get(id) ?? f
    f.waiting = expectsReplyTo(f)
    f.replyTo = null
    f.known = true
    this.#scheduleSave()
    this.emit('state')
    this.emit('log', id)
    await this.refreshSentStatus('send')
    return { ok: true }
  }

  async sendAttachment(id, photo, caption = "") {
    let f = this.friends.get(id)
    if (!f || !(photo?.data || photo?.lost)) return { ok: false, error: '沒有內容或找不到好友' }
    if (isNoticeFriend(f)) return { ok: false, error: '「通知」對話不能回信' }
    const cap = String(caption ?? '').trim()
    if (cap.length > MAX_BODY - 200) return { ok: false, error: `說明文字超過 ${MAX_BODY - 200} 字` }
    if (typeof this.transport.sendAttachment !== "function") return { ok: false, error: "這個版本不能傳照片或檔案" }
    const payload = { ...this.#personFlag(f), kind: photo.kind === 'file' ? 'file' : 'image', to_node: f.node, to_agent: f.agent || undefined, reply_to: f.replyTo || undefined, caption: cap, name: photo.name, data: photo.data, width: photo.width, height: photo.height, thumb: photo.thumb || undefined, ...(photo.client_id ? { client_id: photo.client_id } : {}) }
    let r
    try { if (photo.lost) throw new Error(photo.lost); r = await this.transport.sendAttachment(payload) } catch (e) {
      const msg = friendlyPhotoError(e.message)
      notify('send_failed', { text: withFileName(photo.name, msg) }, this.#recordCtx(id))
      this.emit('log', id)
      return { ok: false, error: msg, noted: true }
    }
    const now = this.now()
    const isFile = photo.kind === 'file'
    const mine = { id: r?.attachment_id, kind: isFile ? 'file' : 'image', name: r?.name || photo.name, mime: isFile ? fileMimeOf(r?.name || photo.name) : 'image/webp', bytes: r?.bytes ?? null, width: photo.width ?? null, height: photo.height ?? null, thumb: photo.thumb ?? null, expires_at: expiresAt(now), expired: false }
    // 信已寄出、但附件沒附上（#1205）：「我」那封照常顯示（不然本人會以為沒寄出而重寄整封），只是不放沒附上的照片，下面再加一行寫缺哪個
    const lack = typeof r?.missing_note === 'string' && r.missing_note ? r.missing_note : null
    const photos = lack ? [] : normalizePhotos([mine])
    const mid = typeof r?.id === 'string' ? r.id : null
    this.#pushMine(id, { k: 'me', text: lack && !cap ? (r?.name || photo.name || '') : cap, t: now, ...(mid ? { id: mid } : {}), ...(photos.length ? { photos } : {}) })
    this.#talked(id)
    if (lack) notify('attach_lack', { text: lack }, this.#recordCtx(id, { t: now }))
    f = this.friends.get(id) ?? f
    f.waiting = expectsReplyTo(f)
    f.replyTo = null
    f.known = true
    this.#scheduleSave()
    this.emit('state')
    this.emit('log', id)
    await this.refreshSentStatus('send')
    return lack ? { ok: true, warning: lack } : { ok: true }
  }

  async nudge(id) {
    const f = this.friends.get(id)
    if (!f) return { ok: false, error: '找不到好友' }
    if (isNoticeFriend(f)) return { ok: false, error: '「通知」對話不能回信' }
    let sent
    try { sent = await this.transport.send({ to_node: f.node, to_agent: f.agent || undefined, nudge: true, from_agent: this.windowName, expects_reply: false, ...this.#personFlag(f) }) }
    catch (e) { return this.#fail(id, e) }
    const rid = typeof sent?.id === 'string' ? sent.id : null
    notify('nudge_out', {}, this.#recordCtx(id, { mine: true, nudge: true, rid: rid || undefined }))
    f.known = true
    this.#scheduleSave()
    this.emit('log', id)
    return { ok: true }
  }

  #talked(id) {
    const f = this.friends.get(id)
    if (f) f.lastAt = lastTrafficAt(this.logOf(id)) || f.lastAt
  }
  #pushMine(id, entry) { this.logs.set(id, mergeMine(this.#log(id), entry)) }

  #recordCtx(id, { mine = false, ...entry } = {}) {
    const write = row => (mine ? this.#pushMine(id, row) : this.#log(id).push(row))
    return { friendId: id, sinks: { B: recordSink(write) }, entry: { t: this.now(), ...(mine ? { mine } : {}), ...entry } }
  }

  addBarRecord(id, text, rid, look) {
    const line = clipRecordLine(text)
    if (!this.friends.has(id) || !line) return false
    const lg = this.#log(id), at = rid ? lg.findIndex(m => m.rid === rid) : -1
    if (at >= 0) lg[at] = { ...lg[at], text: line, ...(look === 'event' ? { event: true } : {}) }; else lg.push(recordRow(line, { t: this.now(), rid: rid || undefined, event: look === 'event' ? true : undefined }))
    this.#scheduleSave(); this.emit('log', id); return true
  }

  #personFlag(f) {
    return isAsnWindow(f) ? {} : { person: true }
  }

  #deviceName(node) { return deviceNameOf(node, { nodeNames: this.nodeNames, friends: [...this.friends.values()] }) }
  async syncHistory(id, { force = false, background = false } = {}) {
    const f = this.friends.get(id)
    if (!f || !this.transport.history || this.historyOff) return 0
    if (this.historyBusy.has(id)) { if (!background) this.historyBusy.set(id, false); return 0 }
    const last = this.historyAt.get(id) ?? 0
    if (!force && sinceMs(last, this.now()) < HISTORY_MIN_GAP_MS) return 0
    this.historyBusy.set(id, background)
    this.historyAt.set(id, this.now())
    try {
      const seen = f.historyTo ?? firstTalkAt(this.logOf(id))
      const { rows, to: newest, from } = await historySince((...page) => this.transport.history(f.node, f.agent || '', f.partnerId || null, ...page), seen, e => this.log(`history catch up ${id} failed: ${e.message}`))
      this.historyRetry.done(id); this.#setHistoryFailed(id, false)
      if (from !== null) this.#historyFrom.set(id, Math.min(from, this.#historyFrom.get(id) ?? from))
      const first = firstTalkAt(this.logOf(id)), to = seen === null && first !== null && first < from ? first : newest
      if (to !== null && to !== f.historyTo) { f.historyTo = to; this.#scheduleSave() }
      const { log, added, moved } = mergeHistory(this.logOf(id), rows, f.nick, { selfNode: this.selfNode, deviceOf: node => this.#deviceName(node) })
      if (!added && !moved) return 0
      this.logs.set(id, log)
      f.known = true
      this.#talked(id)
      this.#scheduleSave()
      this.emit('state')
      this.emit('log', id)
      return added
    } catch (e) {
      if (historyUnsupported(e.message)) { this.historyOff = true; this.historyRetry.done(id); this.#setHistoryFailed(id, false) } else this.#historyMissed(id, { signedOut: readSyncSignedOut(e), background: this.historyBusy.get(id) })
      this.log(`history ${id} failed: ${e.message}`)
      return 0
    } finally { this.historyBusy.delete(id) }
  }

  #historyMissed(id, { signedOut, background }) {
    if (!signedOut) this.historyAt.delete(id)
    this.#setHistoryFailed(id, !signedOut)
    if (!background && this.friends.has(id)) this.historyRetry.failed(id, { idle: signedOut })
  }
  #setHistoryFailed(id, failed) {
    const f = this.friends.get(id)
    if (!f || (f.historyFailed === true) === failed) return
    f.historyFailed = failed
    this.emit('state')
  }

  setViewBase(n, reading = '') {
    if (this.viewBase === n) return
    const extra = this.viewBase + (this.olderExtra.get(reading) ?? 0) - n
    if (reading && extra > 0) this.olderExtra.set(reading, extra); else this.olderExtra.delete(reading)
    this.viewBase = n
    for (const id of [...this.logs.keys()]) this.emit('log', id)
  }
  trimOlder(id) { return this.olderExtra.delete(id) && (this.emit('log', id), true) }
  async loadOlder(id) {
    const f = this.friends.get(id)
    const shown = f ? hiddenStep(this.logOf(id).length, this.paneViewOf(id).length) : 0
    if (shown > 0) { this.olderExtra.set(id, (this.olderExtra.get(id) ?? 0) + shown); this.emit('log', id); return { more: true, added: shown } }
    if (!f || !this.transport.history || this.historyOff || this.olderDone.has(id)) return { more: false, added: 0 }
    if (this.olderBusy.has(id)) return { more: true, added: 0, busy: true }
    this.olderBusy.add(id)
    try {
      const busy = () => this.historyBusy.has(id), empty = () => olderCursor(this.logOf(id)) === null
      if (empty()) return await firstHistory({ busy, empty, asked: () => this.historyAt.has(id) || this.historyOff, sync: () => this.syncHistory(id, { force: true }) })
      await untilIdle(busy)
      if (f.historyTo < this.#historyFrom.get(id)) await this.syncHistory(id, { force: true })
      const cursor = olderCursor(this.logOf(id))
      const r = await this.transport.history(f.node, f.agent || '', f.partnerId || null, olderBeforeIso(cursor), OLDER_PAGE)
      const verdict = judgeOlder(r?.messages, cursor, OLDER_PAGE)
      if (!verdict.supported) { this.olderDone.add(id); this.log(`history older ${id}: 後台忽略 before，停止往上載入`); return { more: false, added: 0 } }
      const { log, added, moved } = mergeHistory(this.logOf(id), r?.messages, f.nick, { selfNode: this.selfNode, deviceOf: node => this.#deviceName(node) })
      if (added || moved) {
        this.logs.set(id, log)
        this.olderExtra.set(id, (this.olderExtra.get(id) ?? 0) + added)
        this.#scheduleSave()
        this.emit('log', id)
      }
      const more = verdict.more && added > 0   // 一則都沒補進來也算到底（免得一直問）
      if (!more) this.olderDone.add(id)
      return { more, added }
    } catch (e) {
      this.log(`history older ${id} failed: ${e.message}`)
      if (historyUnsupported(e.message)) { this.olderDone.add(id); return { more: false, added: 0 } }
      return { more: true, added: 0, error: true, ...(readSyncSignedOut(e) ? { signedOut: true } : {}) }
    } finally { this.olderBusy.delete(id) }
  }

  #fail(id, e) {
    this.log(`send ${id} failed: ${e.message}`); notify('send_lost', { text: friendlySendError(e.message) }, this.#recordCtx(id))
    this.emit('log', id)
    return { ok: false, error: e.message }
  }

  #commandChatOf(replyTo) {
    if (typeof replyTo !== 'string' || !replyTo) return null
    for (const [id, lg] of this.logs) {
      if (id === NOTICE_ID || !this.friends.has(id) || isNoticeFriend(this.friends.get(id))) continue
      if (lg.some(x => x.k === 'me' && x.id === replyTo && typeof x.text === 'string' && x.text.startsWith('/'))) return id
    }
    return null
  }

  #markReplied(replyTo, at) {
    const moved = new Set()
    for (const [id, lg] of this.logs) {
      for (const m of lg) {
        if (m.k === 'me' && m.id === replyTo && !m.repliedAt) {
          m.repliedAt = at
          moved.add(id)
        }
      }
    }
    this.#ticksMoved(moved)
  }

  #ticksMoved(ids) {
    if (!ids.size) return
    this.#scheduleSave()
    this.emit('state')
    for (const id of ids) this.emit('log', id)
  }

  async refreshSentStatus(why = 'poll') {
    if (typeof this.transport.sentStatus !== 'function') return
    if (!STATUS_FORCE_WHY.has(why)) {
      if (!this.isActive()) return
      if (this.#lastStatusAt !== null && sinceMs(this.#lastStatusAt, this.now()) < STATUS_MIN_GAP_MS) return
    }
    if (this.statusPulling) { this.statusAgain = true; return }
    this.statusPulling = true
    try {
      do {
        this.statusAgain = false
        const ids = collectPollIds(this.logs, this.now(), why === 'force' ? new Map() : this.#polledAt, why === 'poll' ? age => statusEvery(age, this.listPace) : pollEveryMs)
        if (!ids.length) break
        const moved = new Set()
        for (const batch of chunkIds(ids)) {
          const rows = await this.transport.sentStatus(batch)
          if (!Array.isArray(rows)) continue
          const at = this.now()
          for (const id of batch) this.#polledAt.set(id, at)
          for (const row of rows) {
            for (const [id, lg] of this.logs) {
              for (const m of lg) if (applyStatusRow(m, row)) moved.add(id)
            }
          }
        }
        this.#ticksMoved(moved)
      } while (this.statusAgain)
    } catch (e) { this.log(`sent_status failed (${why}): ${e.message}`) }
    finally {
      this.statusPulling = false
      this.#lastStatusAt = this.now()
      const alive = new Set()
      for (const lg of this.logs.values()) for (const m of lg) if (m?.id) alive.add(m.id)
      for (const id of [...this.#polledAt.keys()]) if (!alive.has(id)) this.#polledAt.delete(id)
    }
  }

  markRead(id, shows) {
    const f = this.friends.get(id)
    if (isNoticeFriend(f)) { this.#noticeReads.read(f, this.logOf(id), shows); return }
    if (f) this.#advanceRead(id)
    if (f && f.unread) { f.unread = 0; this.#scheduleSave(); this.emit('state') }
  }

  #advanceRead(id) {
    const f = this.friends.get(id)
    const key = f && readKey(f)
    const at = lastIncomingAt(this.logs.get(id))
    if (!key || !at || at <= (this.readMarks[key] ?? 0)) return
    this.readMarks[key] = at
    this.readDirty[key] = at
    this.#scheduleReadSync()
    this.#scheduleSave()
  }
  #scheduleReadSync() {
    if (this.readOff || this.readTimer || typeof this.transport.readSync !== 'function') return
    this.readTimer = setTimeout(() => { this.readTimer = null; void this.syncReads() }, READ_DEBOUNCE_MS)
  }
  #readsDue() { return Object.keys(this.readDirty).length > 0 || [...this.friends.values()].some(f => f.unread > 0 && !f.archived && (isNoticeFriend(f) || readKey(f))) }
  async syncReads(force = false) {
    if (this.readOff || this.readBusy || typeof this.transport.readSync !== 'function') return
    if (!force && this.readSynced && !this.#readsDue()) return
    this.readBusy = true
    try {
      const marks = batchOf(this.readDirty)
      const r = await this.transport.readSync({ marks })
      for (const m of marks) if (this.readDirty[m.key] === m.at) delete this.readDirty[m.key]
      if (marks.length) this.#scheduleSave()
      const remote = cleanMarks(r?.marks)
      this.#applyRemoteMarks(remote)
      this.#noticeReads.resend(marks, remote)
      this.readSynced = true
      if (Object.keys(this.readDirty).length) this.#scheduleReadSync()
    } catch (e) {
      this.readSynced = false
      if (readSyncUnsupported(e.message)) this.readOff = true
      else if (!readSyncSignedOut(e)) this.log(`read_sync failed: ${e.message}`)
    } finally { this.readBusy = false }
  }
  #applyRemoteMarks(remote) {
    let changed = false
    for (const [k, v] of Object.entries(remote)) if (v > (this.readMarks[k] ?? 0)) this.readMarks[k] = v
    for (const f of this.friends.values()) {
      if (!f.unread) continue
      if (isNoticeFriend(f)) { this.#noticeReads.settle(f, this.logOf(f.id)); continue }
      const key = readKey(f)
      const mark = key ? this.readMarks[key] : 0
      if (!mark) continue
      const left = unreadAfter(this.logs.get(f.id), mark)
      if (left < f.unread) { f.unread = left; changed = true }
    }
    if (changed) { this.#scheduleSave(); this.emit('state') }
  }
  #log(id) { if (!this.logs.has(id)) this.logs.set(id, []); return this.logs.get(id) }
  logOf(id) { return this.logs.get(id) ?? [] }
  paneViewOf(id) { return this.logOf(id).slice(-(this.viewBase + (this.olderExtra.get(id) ?? 0))) }
  viewOf(id) { return this.logOf(id).slice(-(VIEW_BASE + (this.olderExtra.get(id) ?? 0))) }
  snapshot() { return withDeviceLabels({ conn: this.conn, connWhy: this.connWhy, unnumbered: this.unnumbered.length, unnumberedList: this.unnumbered.map(u => ({ node: u.node, name: u.name })), windowName: this.windowName, selfNode: this.selfNode, nodeOrder: [...this.nodeOrder], nodeNames: { ...this.nodeNames }, nodeFacts: { ...this.nodeFacts }, nodeKinds: { ...this.nodeKinds }, asn: this.asn, asnLast: this.asnLast, cloudOnline: this.cloudOnline, cloudState: this.cloudState, friends:[...this.friends.values()].map(f => ({ ...f })) }, { removed: this.removedNodes?.() }) }

  saveSoon() { this.#scheduleSave() }
  #scheduleSave() { if (!this.saveTimer) this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.flush() }, 300) }
  async flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null }
    const withLog = [...this.friends.values()].filter(f => this.logs.has(f.id) || f.known)
    const base = { friends: withLog.map(f => ({ ...savedFriendOf(f), ...(Number.isFinite(f.historyTo) ? { historyTo: f.historyTo } : {}) })), ...(Object.keys(this.readDirty).length ? { readDirty: this.readDirty } : {}), ...this.#counted.saved(), ...this.unsent?.saved() }
    try {
      const { data, dropped, keep, trimmed } = fitSave({ base, logs: this.logs, keepMax: LOG_KEEP, keepMin: LOG_KEEP_MIN, limit: this.saveLimit })
      const note = dropped.length ? `save dropped: 存檔仍太大，這幾位的往來記錄先不存（記憶體保留）：${dropped.join('、')}` : trimmed ? `save trimmed: 存檔太大，每位夥伴只存最近 ${keep} 列` : ''
      if (note && note !== this.savedNote) this.log(note)
      this.savedNote = note
      await withTimeout(this.store.save(data), this.stepMs, 'save')
    } catch (e) { this.log(`save failed: ${e.message}`) }
  }
}
