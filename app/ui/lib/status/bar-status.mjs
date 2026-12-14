// 對話底部那一條（畫面規範 4A-2F，位置 F）的固定函式：這一條只有「額度列」與「訊息」兩種內容，
// 所有要在這一條上顯示的東西（等回信、跳轉、存檔與照片、語音與通話、夥伴操作、遠端看與打字）一律呼叫這裡，
// 不自己存「要不要顯示」、不自己決定誰蓋過誰、不自己排消失的計時（開發紀律四之二，擁有者 2026-12-06）。
// 純邏輯：不碰畫面、不碰 Tauri，node 與瀏覽器都能跑；時鐘、計時器、留記錄的出口、用量列開關都由外面傳進來，測試用假的。
//
// 呼叫端只傳：訊息（一行字）、秒數、優先級（0～99 的整數），再加識別鍵、屬於哪位夥伴、樣式（只管顏色）、選項（留記錄、一行放不下時不截的固定頭尾）。
// 內部只有一條規則：優先級大的先顯示；同優先級最新的先顯示；被蓋住的訊息，等上面那則撤回或到期後依同一規則接著顯示。
// 沒有「依種類查順位表」：優先級的數字集中在 BAR_PRIORITY，來源只引用名字。
import { toastDuration } from '../core/ui-kit.mjs'
import { oneLine } from '../chat/text.mjs'

/** 優先級的合法範圍（整數）。超出範圍或不是整數的值會被夾回來並寫進 console，不會靜默 */
export const BAR_PRIORITY_MIN = 0
export const BAR_PRIORITY_MAX = 99

/**
 * 各來源用的優先級。數字之間的先後關係保留 #2177 的規矩：
 * 別台連到這台（beingViewed）> 遠端打字送不出去的紅字 > 語音 > 需要動手的遠端提示 > 存檔 = 失敗 > 夥伴操作進度 > 資訊級遠端狀態 > 其他（等回信、跳轉等）。
 * 別台連到這台的紅字與遠端打字送不出去的紅字（紅條）因此不會被一般訊息蓋掉。新來源要用就引用這裡的名字；不夠用要在同一張 PR 加一列並補測試。
 */
export const BAR_PRIORITY = Object.freeze({
  beingViewed: 95,
  remoteTyping: 90,
  voice: 70,
  remoteHint: 60,
  save: 50,
  failure: 50,
  progress: 40,
  remoteInfo: 30,
  other: 20,
})

/** 沒傳秒數時顯示幾秒就切回額度列（失敗例外：沒傳秒數時用結果提示的 toastDuration，6～12 秒，要給足時間讀） */
export const BAR_SECONDS_DEFAULT = 5

/**
 * 一行放不下的字數門檻（用字數判定，不量像素）：超過就視為「會被截掉」，除了上條，同時在對話尾端留一行記錄。
 * 手機寬 390 的條約放 28～30 個中文字，取 30：電腦寬的條放得下更多，所以電腦上偶爾多留一行記錄，不會少留。
 */
export const BAR_LONG_CHARS = 30

/** 寫進對話尾端的一行記錄最多幾個字（再長的原因說明只留前面這一段；原文照舊進 console） */
export const BAR_RECORD_MAX_CHARS = 600

export const HANDOVER_PATH_MARK = '交接檔位置：'
const flat = s => String(s ?? '').replace(/\s+/g, ' ')
export function clipRecord(text, max = BAR_RECORD_MAX_CHARS) {
  if (typeof text !== 'object' || text === null) return flat(text).trim().slice(0, max)
  const head = flat(text.head).trimStart(), path = flat(text.path).trim(), tail = flat(text.tail).trimEnd()
  if (head.length + path.length + tail.length <= max) return head + path + tail
  const room = max - head.length - tail.length, cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  const name = cut >= 0 ? path.slice(cut) : ''
  if (room < name.length + 1) return (head + path + tail).slice(0, max)
  return `${head}${path.slice(0, room - name.length - 1)}…${name}${tail}`
}

/**
 * 樣式（只管顏色，不影響先後）→ 條上要掛的 class。只用現有的樣式，不新增顏色與元件：
 * 遠端狀態用 typing-remote＋typing-info／ask／warn／danger，夥伴操作用 typing-op＋is-working／done／failed，一般訊息不掛。
 */
export const BAR_TONES = Object.freeze({
  plain: Object.freeze([]),
  info: Object.freeze(['typing-remote', 'typing-info']),
  ask: Object.freeze(['typing-remote', 'typing-ask']),
  warn: Object.freeze(['typing-remote', 'typing-warn']),
  danger: Object.freeze(['typing-remote', 'typing-danger']),
  working: Object.freeze(['typing-op', 'is-working']),
  ok: Object.freeze(['typing-op', 'is-done']),
  fail: Object.freeze(['typing-op', 'is-failed']),
})

const noop = () => {}

/** 這句話一行放不下嗎（字數判定，中文一個字算 1） */
export const isLongText = text => [...oneLine(text)].length > BAR_LONG_CHARS

/**
 * 要不要留記錄：
 *   record === false → 不留（進行中、等待、跳轉、遠端打字這類）；record === true → 留；
 *   沒指定 → 失敗（樣式 fail）與一行放不下的長訊息留，其他短暫的不留。
 */
export function wantsRecord({ tone = 'plain', text = '', record } = {}) {
  if (record === false) return false
  if (record === true) return true
  return tone === 'fail' || isLongText(text)
}

/**
 * 條上的字拆成「固定頭、中間、固定尾」三段：一行放不下時只截中間（用「…」），頭尾一個字都不截。
 * 為什麼要有：別台連線那句是「名字 正在遠端操控」，名字（電腦名）一長，從尾端截就會把最重要的
 * 「正在遠端操控」吃掉。呼叫端只傳整句 text 加選用的 head、tail 字串，拆法在這裡；
 * text 沒有以 head 開頭、以 tail 結尾（或兩段加起來比整句還長）就整句當中間，不拆（不憑空出字）。
 */
export function barTextParts(text, head, tail) {
  const squash = s => (typeof s === 'string' ? s.replace(/\s+/g, ' ') : '')
  const h = squash(head), t = squash(tail)
  if (!h && !t) return { head: '', mid: text, tail: '' }
  if (h.length + t.length > text.length || !text.startsWith(h) || !text.endsWith(t)) return { head: '', mid: text, tail: '' }
  return { head: h, mid: text.slice(h.length, text.length - t.length), tail: t }
}

/**
 * 對話尾端那一行置中小字記錄（k:'sys'，跟「沒有傳出去：…」同一種，畫面用 .sys；不新增 class）的列。
 * 建這種列的唯一出口：底部條的失敗與長訊息、夥伴操作交接的結果、震動都從這裡出（震動多帶 nudge／mine／rid，欄位與畫面不變）。
 * extra 裡值是 undefined 的欄位不放進去（不要憑空多一個空欄位）
 */
export function barRecordEntry({ text, t, ...extra } = {}) {
  const more = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined))
  return { k: 'sys', ...more, text, t }
}

/** 優先級夾回 0～99 的整數；沒給或不是數字用 BAR_PRIORITY.other。回 { value, fixed }，fixed＝有被修過（呼叫端寫 console） */
export function normalizePriority(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return { value: BAR_PRIORITY.other, fixed: v !== undefined }
  const r = Math.min(BAR_PRIORITY_MAX, Math.max(BAR_PRIORITY_MIN, Math.round(v)))
  return { value: r, fixed: r !== v }
}

/** 秒數：沒給＝預設 5 秒；0＝不自己消失（由來源用識別鍵撤回）；負數、不是數字、無限大退回預設並回報。回 { ms（null＝不消失）, fixed } */
export function normalizeSeconds(v) {
  if (v === undefined || v === null) return { ms: BAR_SECONDS_DEFAULT * 1000, fixed: false }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return { ms: BAR_SECONDS_DEFAULT * 1000, fixed: true }
  return { ms: v === 0 ? null : Math.round(v * 1000), fixed: false }
}

/**
 * 這一條現在畫什麼：只有兩種內容。有訊息就畫訊息，沒有就畫額度列。
 * 額度列也沒有的時候：手機關掉「對話底部顯示用量列」＝整條不佔位（usage-strip-off）；群組與通知對話本來就沒有額度列＝留一條空的。
 * 回 { kind: 'message'｜'usage'｜'off'｜'empty', classes }
 */
export function barView({ message = null, usageShown = false, usageOn = true } = {}) {
  if (message) return { kind: 'message', classes: [...message.classes] }
  if (usageShown) return { kind: 'usage', classes: ['usage-strip'] }
  if (usageOn === false) return { kind: 'off', classes: ['usage-strip-off'] }
  return { kind: 'empty', classes: [] }
}

/**
 * 建一個底部條的訊息管理員（每個對話區一個）。
 *   now／setTimer／clearTimer：時鐘與計時器，測試傳假的（預設不能直接放 setTimeout，WebView2 會丟 Illegal invocation）
 *   record(e)：留記錄的出口，e＝{ friendId, text, tone, key }（friendId＝那位夥伴的對話代號），由外面寫進那位夥伴的對話尾端
 *   usageOn()：有沒有額度列可以回去（手機的「對話底部顯示用量列」開關）。沒有額度列可回時，只有成功類（樣式 ok）訊息仍會自己消失，
 *              其他訊息留到下一則訊息蓋掉、來源撤回、或離開這位夥伴的對話才清
 *   log：console 的出口。只記識別鍵、樣式、優先級、字數，不記整句（整句可能帶個資，#2811）；完整文字電腦放 title
 */
export function createBarStatus({
  now = () => Date.now(),
  setTimer = (f, ms) => setTimeout(f, ms),
  clearTimer = h => clearTimeout(h),
  record = noop,
  usageOn = () => true,
  log = (...a) => console.info(...a),
} = {}) {
  const items = new Map()      // 識別鍵 → { key, text, head, mid, tail, tone, priority, friendId, seq, left（剩下幾毫秒；null＝不自己消失） }
  const subs = new Set()
  let seq = 0, here = '', holding = false   // here＝現在開著的是哪個對話（對話代號）
  let armed = null             // 正在倒數的那一則：{ key, due, handle }。只有「現在顯示的那一則」在倒數，被蓋住的先停著，免得看不到就倒完了

  const emit = () => { for (const f of [...subs]) { try { f() } catch (e) { log('[ASN] 對話底部：訂閱者出錯', String(e?.message ?? e)) } } }
  const visible = it => !it.friendId || !here || it.friendId === here   // 還沒說現在開著哪個對話（here 空）就都看得到
  const topItem = () => {
    let best = null
    for (const it of items.values()) {
      if (!visible(it)) continue
      if (!best || it.priority > best.priority || (it.priority === best.priority && it.seq > best.seq)) best = it
    }
    return best
  }
  const canExpire = it => it.left !== null && (usageOn() !== false || it.tone === 'ok')

  function disarm() {
    if (!armed) return
    clearTimer(armed.handle)
    const it = items.get(armed.key)
    if (it && it.left !== null) it.left = Math.max(0, armed.due - now())
    armed = null
  }
  function expire(key) {
    armed = null
    items.delete(key)
    settle()
    emit()
  }
  // 依目前狀態把倒數對齊到「現在顯示的那一則」（暫停中、被蓋住、換了夥伴都會停）
  function settle() {
    const t = topItem()
    if (armed && (holding || !t || armed.key !== t.key || !items.has(armed.key) || !canExpire(t))) disarm()
    if (!armed && !holding && t && canExpire(t)) {
      const key = t.key
      armed = { key, due: now() + t.left, handle: setTimer(() => expire(key), t.left) }
    }
  }

  /**
   * 顯示一則。opts：{ key, text, seconds, priority, friendId, tone, record, head, tail, rid }（欄位意義見檔頭；friendId＝屬於哪位夥伴的對話；
   * rid＝同一件事後台那則小字的編號，記錄用它取代那一則；
   * head、tail＝一行放不下時不截的固定頭尾，見 barTextParts）。
   * 文字空白＝撤回這個識別鍵。同一個識別鍵再顯示＝取代上一則（算最新）。回 true＝有上條或有留記錄
   */
  function show(opts = {}) {
    const key = typeof opts.key === 'string' ? opts.key : ''
    const text = oneLine(opts.text)
    if (!text) { if (key) withdraw(key); return false }
    const tone = Object.hasOwn(BAR_TONES, opts.tone) ? opts.tone : 'plain'
    if (opts.tone !== undefined && tone !== opts.tone) log('[ASN] 對話底部：不認得的樣式，當一般訊息', String(opts.tone))
    const pr = normalizePriority(opts.priority)
    if (pr.fixed) log('[ASN] 對話底部：優先級要是 0～99 的整數，已改成', pr.value, '（原本是', String(opts.priority), '）')
    // 沒傳秒數：失敗要給足時間讀（跟結果提示同一個算法，toastDuration：6 秒起、依字數最多 12 秒）；其他一律 5 秒
    const asked = opts.seconds === undefined && tone === 'fail' ? toastDuration('fail', text) / 1000 : opts.seconds
    const sec = normalizeSeconds(asked)
    if (sec.fixed) log('[ASN] 對話底部：秒數要是 0 或正數，已改用預設', BAR_SECONDS_DEFAULT, '秒（原本是', String(opts.seconds), '）')
    const fid = typeof opts.friendId === 'string' ? opts.friendId : ''
    // 不記整句（#2811）：每一個走底部條的呼叫端都會被連帶寫進 ui.log，整句可能帶路徑、檔名、夥伴名、機器名；只記是哪一則、什麼樣式、多長。
    // 要原文的失敗，由來源在自己那邊記（完整文字電腦仍放 title）
    log('[ASN] 對話底部：', `識別鍵=${key || '（無）'} 樣式=${tone} 優先級=${pr.value} 字數=${[...text].length}`)
    const recorded = wantsRecord({ tone, text, record: opts.record })
    if (recorded) record({ friendId: fid, text, tone, key, ...(opts.rid ? { rid: opts.rid } : {}), ...(opts.look ? { look: opts.look } : {}) })
    if (!key) { log('[ASN] 對話底部：沒有識別鍵，這則不上條（要上條請給 key）'); return recorded }
    if (fid && here && fid !== here) return recorded   // 屬於別位夥伴的對話：只在那邊顯示，這裡不留（記錄照留給那位夥伴）
    if (armed && armed.key === key) disarm()
    const parts = barTextParts(text, opts.head, opts.tail)
    if ((opts.head || opts.tail) && !parts.head && !parts.tail) log('[ASN] 對話底部：固定頭尾跟整句對不上，整句當一般文字', `頭 ${[...String(opts.head ?? '')].length} 字、尾 ${[...String(opts.tail ?? '')].length} 字`)
    items.set(key, { key, text, head: parts.head, mid: parts.mid, tail: parts.tail, tone, priority: pr.value, friendId: fid, seq: ++seq, left: sec.ms })
    settle()
    emit()
    return true
  }

  /** 撤回（來源說這件事結束了）。沒有這一則就什麼都不做 */
  function withdraw(key) {
    if (!items.has(key)) return false
    if (armed && armed.key === key) disarm()
    items.delete(key)
    settle()
    emit()
    return true
  }

  /** 現在開著哪位夥伴的對話：換了就把前一位的訊息清掉（離開那位夥伴的對話才清）；沒有歸屬的訊息不動 */
  function setFriend(id) {
    const next = typeof id === 'string' ? id : ''
    if (next === here) return
    here = next
    if (armed) disarm()
    for (const [k, it] of [...items]) if (it.friendId && it.friendId !== next) items.delete(k)
    settle()
    emit()
  }

  /** 滑鼠停在條上、手指按著：暫停倒數；放開再從剩下的時間繼續（不重新計時） */
  function hold() { if (holding) return; holding = true; settle() }
  function release() { if (!holding) return; holding = false; settle(); emit() }

  /** 用量列開關變了、或外面的狀態變了：重新對齊倒數並通知畫面 */
  function refresh() { settle(); emit() }

  /** 現在該顯示哪一則；沒有就回 null（畫面畫額度列）。title＝完整文字（電腦放 title）；head／mid／tail＝畫面上的三段（沒有固定頭尾時 head、tail 是空字串，mid＝整句） */
  function current() {
    const t = topItem()
    return t ? { key: t.key, text: t.text, head: t.head, mid: t.mid, tail: t.tail, title: t.text, tone: t.tone, classes: [...BAR_TONES[t.tone]], priority: t.priority, friendId: t.friendId } : null
  }

  /** 目前看得到的所有訊息，由先顯示的排到後面（測試與診斷用） */
  function list() {
    return [...items.values()].filter(visible).sort((a, b) => b.priority - a.priority || b.seq - a.seq).map(({ key, text, tone, priority }) => ({ key, text, tone, priority }))
  }

  const subscribe = f => { subs.add(f); return () => { subs.delete(f) } }
  function dispose() { disarm(); items.clear(); subs.clear() }

  return { show, withdraw, setFriend, hold, release, refresh, current, list, subscribe, dispose }
}
