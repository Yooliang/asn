import { confirmCards, decidedCard } from './groups.mjs'
import { ROOM_BACK_MAX, ROOM_FIRST_LOAD, ROOM_KEEP_MAX, ROOM_LOAD_FAIL_TEXT, ROOM_READ_MAX, WAKE_WAIT_MS, applyReads, applyWakes, currentNames, hasPendingReads, hasPendingWakes, mergePartRooms, mergeRoomLog, memberIdentity, needsRead, postError, readSince, readerIdentity, roomAttachErrorText, roomErrorText, roomItems, roomLog, roomsLoginLost, roomsUnsigned, speakerUnknown } from '../mobile/mobile-rooms.mjs'
import { groupErrorText, memberPartners } from './groups.mjs'
import { offlineNames } from './group-offline.mjs'
import { newClientId } from '../core/client-id.mjs'
import { sinceMs } from '../core/paced-query.mjs'
import { createSendOrder } from '../chat/send-order.mjs'
import { makeRoomApi } from '../core/tauri.mjs'
import { withLedger } from '../link/ledger-rooms.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'
import { nextCardRequest, recallCards } from './card-submit.mjs'
import { latestCall } from '../core/latest-call.mjs'
import { createReadAgain } from './read-again.mjs'
import { msgOf } from '../notice/plain-errors.mjs'

const CARD_GONE = /\b(already_decided|expired|not_found|ai_left)\b/
const CARD_STALE = /\bcard_empty\b/

const cleanNames = list => (Array.isArray(list) ? list : []).map(n => (typeof n === 'string' ? n.trim() : '')).filter(Boolean)

export function unmatchedNote(r) {
  const names = cleanNames(r?.unmatched)
  if (!names.length) return null
  return { many: names.length > 1, names: names.join('、') }
}

export function outOfCardsNote(r) {
  const names = cleanNames(r?.out_of_cards)
  return names.length ? { outOfCards: true, names: names.join('、') } : null
}

export function overLimitNote(r) {
  const names = cleanNames(r?.over_limit)
  return names.length ? { overLimit: true, names: names.join('、') } : null
}

function noteRow(n) {
  if (n.fail) return tableRecordRow(n.fail.key, { text: n.fail.text }, { t: n.t, id: `fail-${n.fail.n}` })
  const names = { names: n.names }
  if (n.outOfCards) return tableRecordRow('room_out_of_cards', names, { t: n.t, id: `cards-${n.t}` })
  if (n.overLimit) return tableRecordRow('room_mention_over', names, { t: n.t, id: `over-${n.t}` })
  return tableRecordRow(n.many ? 'room_unmatched_many' : 'room_unmatched_one', names, { t: n.t, id: `unmatched-${n.t}` })
}

export const RECEIPTS_BACKGROUND_MS = 300_000
export const UNSENT_KEEP_MS = 600_000

export function createCardGate({ counter = null } = {}) {
  let prev = new Map()
  return async function pick(why, ids, { rowOf, isVisible }) {
    const out = new Set()
    for (const id of ids) {
      const row = rowOf(id)
      const before = prev.get(id)
      const changed = !before || !row || before.lastSeq !== row.lastSeq || before.unread !== row.unread
      const all = why !== 'timer' && why !== 'bell'
      if (all || (await Promise.resolve().then(() => isVisible(id)).catch(() => false)) === true || (why === 'bell' && changed)) out.add(id)
      else counter?.hit('cards:skippedBackground', id)
    }
    // 快照＝『上次真的重抓確認清單時』的列狀態：沒打到的群組不覆寫，否則計時器那一輪會把變化吃掉、門鈴就看不出來（一審）
    const next = new Map(prev)
    for (const id of ids) {
      const row = rowOf(id)
      if (row && out.has(id)) next.set(id, { lastSeq: row.lastSeq, unread: row.unread })
      else if (!row) next.delete(id)
    }
    prev = next
    return out
  }
}

export function createRoomHub({ invoke, groupApi, selfNode, windowName, readCmd = 'relay_room_read', postCmd = 'relay_room_post', attachCmd = 'relay_send_attachment', roomApi = null, dm = null, ledger = null, photos = false, visible = () => true, watched = visible, now = () => Date.now(), reactive = x => x, onRooms = () => {}, onFail = () => {}, counter = null }) {
  const direct = roomApi ?? makeRoomApi(invoke, { readCmd, postCmd, attachCmd })
  const api = ledger && dm ? withLedger(direct, { dm, ledger }) : direct
  const st = reactive({ rooms: [], loaded: false, err: false, signed: true, late: false, logs: {}, cards: {}, note: '', deciding: {}, decideErr: {}, notices: {}, readErr: {} })
  const raw = id => st.rooms.find(r => r?.id === id) ?? null
  const offlineKeysOf = room => new Set(offlineNames(room?.members).map(n => n.key))
  let part = false
  const missed = ids => st.err || part || ids.some(id => st.readErr[id] && raw(id))
  const rows = (opts = {}) => roomItems(st.rooms, opts)
  const rowOf = id => rows().find(r => r.id === id) ?? null
  const identityOf = id => memberIdentity(raw(id), selfNode, windowName, st.signed)
  const readerOf = id => readerIdentity(raw(id), selfNode, windowName, st.signed)

  const loadRooms = latestCall({
    fetch: () => api.rooms(),
    apply: r => {
      const pushed = new Map(st.rooms.filter(x => x?.pushed === true).map(x => [x.id, x]))
      part = roomsUnsigned(r) && !roomsLoginLost(r)
      const got = Array.isArray(r?.rooms) ? r.rooms : []
      st.rooms = (part ? mergePartRooms(st.rooms, got) : got).map(x => (pushed.get(x?.id)?.last_seq > x.last_seq ? pushed.get(x.id) : x))
      st.err = false; st.loaded = true
      st.signed = r?.signed !== false
      st.late = r?.signed === false && r.reason === 'refresh_failed'
      try { onRooms(r) } catch { console.warn('[ASN]', '群組提醒條（onRooms）出錯，不影響群組本身') }
    },
    fail: e => { st.err = true; try { onFail(e) } catch { console.warn('[ASN]', '群組失敗回呼（onFail）出錯，群組維持失敗狀態') } },
  })
  async function refresh() {
    counter?.hit('list:refresh')
    await loadRooms()
    return st.rooms
  }

  const inView = async id => (await Promise.resolve().then(() => watched(id)).catch(() => false)) === true

  function absorb(room, r, standIn = false) {
    const id = room.id
    const mine = (room.mine ?? []).map(m => m?.member)
    st.logs[id] = applyWakes(applyReads(mergeRoomLog(st.logs[id] ?? [], roomLog(r?.messages, mine, room.members, { photos })), r?.reads), r?.wakes, offlineKeysOf(room), memberPartners(room.members))
    lastReceiptsAt[id] = now()
    if (!standIn) st.cardAsks[id] = Array.isArray(r?.my_card_requests) ? r.my_card_requests : []
  }

  function countIn(room, messages) {
    const fresh = messages.filter(m => m.seq > (room.last_seq ?? 0))
    const last = fresh.at(-1)
    if (!last) return
    for (const m of room.mine ?? []) m.unread = (m.unread ?? 0) + fresh.filter(x => x.from !== m.member && x.from_kind !== 'system' && x.is_seed !== true).length
    Object.assign(room, { last_seq: last.seq, last_at: last.at, last_from: last.from, last_from_name: last.from_name, last_from_kind: last.from_kind, last_body: String(last.body ?? '').slice(0, 120), pushed: true })
  }

  async function take(list, onChange = () => {}) {
    let whole = true
    const taken = []
    for (const r of list) {
      const room = raw(r.room), log = st.logs[r.room], first = r.messages[0].seq
      if (!room || reading.has(r.room) || (log && first > (log.at(-1)?.seq ?? 0) + 1)) { whole = false; continue }
      if (first > (room.last_seq ?? 0) + 1 || r.messages.some(m => m.from_kind === 'system')) whole = false
      if (log) absorb(room, r)
      countIn(room, r.messages)
      api.landed?.(r.room, r.messages)
      taken.push(r.room)
    }
    onChange(taken)
    for (const id of taken) {
      if (!st.logs[id]?.length || !(rowOf(id)?.unread > 0)) continue
      if (!(await inView(id))) continue
      await read(id)
      onChange([id])
    }
    return whole
  }

  let reading = new Set()
  const lastReceiptsAt = {}
  let noWakes = false
  const owed = new Set()
  const readFailText = e => (!st.signed && /\bnot_member\b/.test(msgOf(e)) ? '' : roomErrorText(e)) || ROOM_LOAD_FAIL_TEXT
  const again = createReadAgain({ read: id => read(id, { force: true }) })
  async function read(id, { force = false, mark } = {}) {
    const room = raw(id), row = rowOf(id)
    if (!room || !row) return false
    if (reading.has(id)) { if (force || needsRead(st.logs[id] ?? [], row.lastSeq)) again.busy(id); return false }
    const ident = readerOf(id)
    if (!ident.key) { st.note = '這個群組裡沒有你的身分，沒辦法讀取。'; st.readErr[id] = st.note; return false }
    if (owed.has(id) && !ident.standIn && st.signed) force = true
    const log = st.logs[id] ?? []
    const first = !log.length
    const unread = row.unread > 0
    if (!first && !force && !needsRead(log, row.lastSeq) && !unread) return await refreshReceipts(id, ident, log, force)
    if (counter) {   // 本機計數（#2161 F3）：真的要打後台了，每個成立的條件各記一次
      counter.hit('read:total', id)
      if (first) counter.hit('read:first', id)
      if (force) counter.hit('read:force', id)
      if (needsRead(log, row.lastSeq)) counter.hit('read:needsRead', id)
      if (unread) counter.hit('read:unread', id)
    }
    reading.add(id)
    try {
      const seen = ident.standIn ? false : typeof mark === 'boolean' ? mark : typeof mark === 'function' ? mark() : await inView(id)
      const top = readSince(log, row.lastSeq)
      const behind = !first && row.lastSeq - top > ROOM_READ_MAX
      const since = behind ? row.lastSeq - ROOM_READ_MAX : unread && !first && row.lastSeq - top < ROOM_READ_MAX ? Math.max(0, top - 1) : top
      const page = from => api.read({ room: id, agent: ident.agent || null, since: from, limit: first ? ROOM_FIRST_LOAD : ROOM_READ_MAX, mark: seen })
      let r = await page(since)
      const more = !first && r?.last_seq - since > ROOM_READ_MAX
      if (more) r = await page(r.last_seq - ROOM_READ_MAX)
      if ((behind || more) && r?.messages?.[0]?.seq > top + 1) st.logs[id] = []
      absorb(room, r, ident.standIn)
      if (ident.standIn) owed.add(id)
      else { owed.delete(id); st.myCards[id] = Array.isArray(r?.my_cards) ? r.my_cards : null }
      if (seen) for (const m of room.mine ?? []) if (m.member === ident.key) m.unread = 0
      st.note = ''
      delete st.readErr[id]
      return true
    } catch (e) { if (!st.signed) owed.add(id); st.note = readFailText(e); st.readErr[id] = st.note; return false } finally { reading.delete(id); again.ended(id, !st.readErr[id]) }
  }

  async function loadBack(id, seq) {
    const room = raw(id)
    const has = () => (st.logs[id] ?? []).some(e => e?.seq === seq)
    if (!Number.isInteger(seq) || seq < 1 || !room) return { found: false }
    if (has()) return { found: true }
    const ident = readerOf(id)
    if (!ident.key) return { found: false }
    const log = st.logs[id] ?? []
    const oldest = log.length ? log[0].seq : (Number.isInteger(room.last_seq) ? room.last_seq + 1 : seq + 1)
    if (seq >= oldest) return { found: false }
    if (oldest - seq > ROOM_BACK_MAX) return { found: false, tooOld: true }
    const mine = (room.mine ?? []).map(m => m?.member)
    const back = []
    let since = seq - 1
    try {
      while (since < oldest - 1) {
        const r = await api.read({ room: id, agent: ident.agent || null, since, limit: Math.min(ROOM_READ_MAX, oldest - 1 - since), mark: false })
        const got = roomLog(r?.messages, mine, room.members, { photos })
        if (!got.length) break
        back.push(...got)
        const top = Math.max(...got.map(e => e.seq))
        if (!(top > since)) break
        since = top
      }
    } catch { return { found: has(), error: true } }
    const cur = st.logs[id] ?? []
    if (cur.length && cur[0].seq > oldest) return { found: has(), error: true }
    if (back.length) st.logs[id] = mergeRoomLog(cur, back, ROOM_KEEP_MAX)
    return has() ? { found: true } : { found: false, tooOld: true, ...(back.length && cur.length >= ROOM_KEEP_MAX ? { full: true } : {}) }
  }

  async function refreshReceipts(id, ident, log, force = false) {
    const wakeWait = !noWakes && hasPendingWakes(log, now())
    if (!hasPendingReads(log) && !wakeWait) return false
    const seen = (await Promise.resolve().then(() => visible(id)).catch(() => false)) === true
    if (!force && !seen && Number.isFinite(lastReceiptsAt[id]) && sinceMs(lastReceiptsAt[id], now()) < RECEIPTS_BACKGROUND_MS) { counter?.hit('receipts:skippedBackground', id); return false }
    lastReceiptsAt[id] = now()
    if (counter) { if (hasPendingReads(log)) counter.hit('receipts:reads', id); if (wakeWait) counter.hit('receipts:wakes', id) }
    try {
      const r = await api.read({ room: id, agent: ident.agent || null, since: log[log.length - 1].seq, limit: 1, mark: false })
      if (wakeWait && !Array.isArray(r?.wakes)) noWakes = true
      const cur = st.logs[id] ?? log
      const next = applyWakes(applyReads(cur, r?.reads), r?.wakes, offlineKeysOf(raw(id)), memberPartners(raw(id)?.members))
      if (next !== cur) { st.logs[id] = next; return true }
    } catch (e) { console.info('[ASN] room receipts refresh failed', String(e?.message ?? e)) }
    return false
  }

  const markCards = (id, cards = st.cards[id]) => {
    for (const c of cards ?? []) {
      if (c.status === 'pending' || !st.decideErr[c.id]) continue
      if (st.note === st.decideErr[c.id]) st.note = ''
      delete st.decideErr[c.id]
    }
    st.cards[id] = (cards ?? []).map(c => ({ ...c, error: st.decideErr[c.id] ?? '', busy: st.deciding[c.id] === true }))
  }
  const anyUnread = () => rows().some(r => r.unread > 0)
  async function awaitingReads() {
    const since = now() - WAKE_WAIT_MS
    for (const [id, log] of Object.entries(st.logs)) if (raw(id) && hasPendingReads(log.filter(e => e?.t > since)) && await inView(id)) return true
    return false
  }

  const cardLoads = {}
  async function loadCards(id, why = 'other') {
    if (!raw(id)) return
    counter?.hit(`cards:${why}`, id)
    cardLoads[id] ??= latestCall({ fetch: () => groupApi.confirmList(id), apply: r => { if (r) markCards(id, confirmCards(r.confirms)) }, fail: () => {} })
    await cardLoads[id]()
  }

  async function open(id, { mark } = {}) { await refresh(); await Promise.all([read(id, { force: true, mark }), loadCards(id)]); recallCards(st, id) }

  const postStop = (id, text, identity) => (st.loaded && !speakerUnknown(raw(id), identity, st.signed) ? postError(text, { signedIn: true, identity }) : ROOM_LOAD_FAIL_TEXT)
  const inOrder = createSendOrder()
  async function post(id, text, opts = {}) {
    const ident = identityOf(id)
    const err = postStop(id, text, ident)
    if (err) { st.note = err; return false }
    const reply = Number.isInteger(opts?.replySeq) && opts.replySeq > 0 ? { reply_to: opts.replySeq } : {}
    const key = opts?.clientId ?? postKeyOf(id, text, reply)
    try {
      const r = await inOrder(id, () => api.post({ room: id, body: text, ...(ident.agent ? { from_agent: ident.agent } : {}), ...reply, client_id: key }))
      unsent.delete(id)
      opts?.sent?.(r?.seq)
      st.note = ''
      noteMissed(id, r)
      await refresh(); await read(id, { force: true })
      return true
    } catch (e) { unsent.set(id, { text, reply: reply.reply_to, key, t: now() }); st.note = roomErrorText(e); return false }
  }

  function noteMissed(id, r) {
    const warns = [unmatchedNote(r), overLimitNote(r), outOfCardsNote(r)].filter(Boolean)
    if (warns.length) st.notices[id] = [...(st.notices[id] ?? []), ...warns.map(w => ({ seq: Number.isInteger(r?.seq) ? r.seq : null, ...w, t: now() }))].slice(-20)
  }

  const unsent = new Map()
  function postKeyOf(id, text, reply) {
    const last = unsent.get(id)
    return last && now() - last.t < UNSENT_KEEP_MS && last.text === text && last.reply === reply.reply_to ? last.key : newClientId()
  }

  let failSeq = 0
  function noteFail(id, key, text, seq = null) {
    failSeq += 1
    st.notices[id] = [...(st.notices[id] ?? []), { seq, after: seq ?? st.logs[id]?.at(-1)?.seq ?? raw(id)?.last_seq ?? 0, fail: { key, text, n: failSeq }, t: now() }].slice(-20)
  }

  function view(id) {
    const log = currentNames(st.logs[id] ?? [], raw(id)?.members), notes = st.notices[id]
    if (!notes?.length) return log
    const placed = notes.map(n => ({ fail: Boolean(n.fail), row: noteRow(n), at: n.fail ? log.findLastIndex(e => e.seq <= n.after) : log.findIndex(e => e.seq === n.seq) }))
    const rows = keep => placed.filter(keep).map(p => p.row)
    return [...rows(p => p.at < 0 && p.fail), ...log.flatMap((e, i) => [e, ...rows(p => p.at === i)]), ...rows(p => p.at < 0 && !p.fail)]
  }

  async function postAttachment(id, item, caption = '') {
    const ident = identityOf(id)
    const err = postStop(id, '附件', ident)
    if (err) { st.note = err; return false }
    if (!item?.data) { st.note = '沒有內容'; return false }
    try {
      const sent = await api.attach({ room: id, ...(ident.agent ? { from_agent: ident.agent } : {}), kind: item.kind === 'file' ? 'file' : 'image', caption: String(caption ?? '').trim(), name: item.name, data: item.data, width: item.width, height: item.height, thumb: item.thumb || undefined, ...(Number.isInteger(item.reply_to) && item.reply_to > 0 ? { reply_to: item.reply_to } : {}), ...(item.client_id ? { client_id: item.client_id } : {}) })
      if (typeof sent?.missing_note === 'string' && sent.missing_note) noteFail(id, 'attach_lack', sent.missing_note, Number.isInteger(sent.seq) ? sent.seq : null)
      st.note = ''
      noteMissed(id, sent)
      await refresh(); await read(id, { force: true })
      return true
    } catch (e) { st.note = roomAttachErrorText(e); return false }
  }

  async function decide(id, cardId, approve) {
    if (st.deciding[cardId]) return false
    st.deciding[cardId] = true
    delete st.decideErr[cardId]
    markCards(id)
    try {
      await groupApi.confirmDecide(id, cardId, approve === true)
      st.note = ''
      markCards(id, decidedCard(st.cards[id], cardId, approve === true))
      await Promise.all([loadCards(id), read(id, { force: true })])
      return true
    } catch (e) {
      st.note = groupErrorText(e)
      st.decideErr[cardId] = st.note
      await loadCards(id)
      return false
    } finally { delete st.deciding[cardId]; markCards(id) }
  }

  Object.assign(st, { cardAsks: {}, myCards: {}, cardSkip: {}, cardLater: {}, cardErr: {}, cardBusy: {} })
  const cardAskOf = id => nextCardRequest(st.cardAsks[id], new Set([...Object.keys(st.cardSkip), ...Object.keys(st.cardLater)]), now())
  function cardViewOf(id) {
    const request = cardAskOf(id)
    if (!request) return null
    const err = st.cardErr[request.id]
    return { request, busy: st.cardBusy[request.id] === true, error: err?.text ?? '', gone: err?.gone === true }
  }
  function skipCard(id, reqId) {
    if (typeof reqId !== 'string' || !reqId) return
    if (st.cardErr[reqId]?.gone) st.cardSkip[reqId] = true
    else st.cardLater[reqId] = id
  }
  async function cardSubmit(id, reqId, submit) {
    if (typeof reqId !== 'string' || !reqId || st.cardBusy[reqId]) return false
    st.cardBusy[reqId] = true
    delete st.cardErr[reqId]
    try {
      await groupApi.cardSubmit(id, reqId, submit === true)
    } catch (e) {
      const raw = String(e?.message ?? e)
      st.cardErr[reqId] = { text: groupErrorText(e), gone: CARD_GONE.test(raw) }
      delete st.cardBusy[reqId]
      console.warn('[ASN]', '執行卡的決定沒送成功，原文見同一時間 invoke 失敗那一行')
      if (CARD_STALE.test(raw)) await read(id, { force: true })
      return false
    }
    delete st.cardBusy[reqId]
    st.cardSkip[reqId] = true
    await read(id, { force: true })
    return true
  }

  async function loadOlder(id) {
    const oldest = () => st.logs[id]?.[0]?.seq ?? 0
    const from = oldest(), had = st.logs[id]?.length ?? 0
    if (from <= 1) return { more: false, added: 0 }
    const r = await loadBack(id, Math.max(1, from - ROOM_FIRST_LOAD))
    const added = oldest() < from ? st.logs[id].length - had : 0
    if (r.error && !added) return { more: true, added: 0, error: true }
    return { more: added > 0 && oldest() > 1, added, ...(!added && r.full ? { full: true } : {}) }
  }

  return { st, raw, forget: () => api.forget?.(), missed, rows, rowOf, identityOf, refresh, read, whenReadAgain: again.when, anyUnread, awaitingReads, take, loadBack, loadOlder, loadCards, open, view, noteFail, post, postAttachment, decide, cardAskOf, cardViewOf, skipCard, cardSubmit }
}