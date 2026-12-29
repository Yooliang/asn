import { visibleName } from '../partner/partner-name.mjs'
import { newClientId } from '../core/client-id.mjs'
import { latestCall } from '../core/latest-call.mjs'
import { msgOf } from '../notice/plain-errors.mjs'
import { CARDS_LOAD_FAILED, grantBody, grantDoneText, grantProblem, memberCards, memberNotes, withAiLabels } from './member-cards.mjs'
import { INVITE_CARDS_REFUSED, INVITE_CARDS_UNREAD, INVITE_CONSENT_NEEDED, INVITE_NOTE, MEMBER_NOTE_TEXT, MEMBER_REMOVE_TEXT, SEED_DEFAULT, addableAi, aiChoices, buildCreate, cardDefaultsOf, cardsRefused, clampSeed, cleanInviteNote, createError, groupErrorText, inviteBody, inviteCardsProblem, inviteCopyFailed, inviteLead, inviteNoteTooLong, inviteView, isIdTaken, isAiMember, isNotMember, memberRows, newGroupId, parseInviteInput, pastedInvite, pastedLine, previewView, seedPreview, sentCards } from './groups.mjs'

const picksKey = keys => JSON.stringify([...new Set(keys)].sort())
const NO_PICKS = picksKey([])
export const VIEWS = ['create', 'invite', 'join', 'manage']
const blank = () => ({
  view: '', busy: false, error: '', note: '',
  name: '', picks: [], choices: [], newId: '',
  target: null, seed: SEED_DEFAULT, lead: '', preview: [], step: '', link: null, copied: '', aiNote: '', sentNote: '', askCards: '', execCards: '', cardsNote: '', sentCards: null, consent: false,
  input: '', code: '', join: null,
  roomId: '', roomName: '', listName: '', newName: '', members: [], addable: [], host: false, external: false, leaving: false, focusAdd: false, removing: '',
  cards: {}, grant: null, notes: {}, editingNote: '', noteDraft: '',
})

export function createGroupFlow({ api, copy, openRoom, refreshRooms, getFriends, getRoom, logOf, reactive = x => x, web = false, onFriends = () => {}, hasRoom = () => true, spot = () => '', watching = () => true }) {
  const state = reactive({ ...blank(), made: null })
  let turn = 0
  const reset = (over = {}) => { turn += 1; Object.assign(state, blank(), over) }
  const fail = e => { state.error = groupErrorText(e, [...state.choices, ...state.addable]); state.busy = false }
  const guard = async fn => {
    if (state.busy) return
    const mine = turn, live = () => mine === turn, at = spot()
    state.busy = true; state.error = ''
    try { await fn(live, at) } catch (e) { if (live()) fail(e) } finally { if (live()) state.busy = false }
  }
  const close = () => {
    if (state.step === 'ready') state.made = null
    reset()
  }
  const otherName = made => {
    if (!made.typed) return false
    made.title = getRoom(made.id)?.name || made.title
    return made.title !== made.typed
  }
  const insideOf = made => {
    const members = getRoom(made.id)?.members
    if (Array.isArray(members)) return picksKey(members.filter(m => m?.mine === true && isAiMember(m)).map(m => m.key))
    return new Set(made.before).size === 1 ? made.before[0] : null
  }
  const otherPicks = made => {
    const inside = made.before?.some(p => p !== made.picks) ? insideOf(made) : null
    made.others = inside === null || inside === made.picks ? '' : inside === NO_PICKS ? 'none' : 'other'
    return made.others
  }
  async function land(live, made) {
    if (made.id && !hasRoom(made.id)) state.made = made
    await refreshRooms()
    if (!live()) return
    const others = otherPicks(made)
    if (made.id && !hasRoom(made.id)) { state.step = 'made'; return }
    if (otherName(made) || others) { state.made = made; state.step = 'ready'; return }
    state.made = null
    close()
    if (made.id) openRoom(made.id)
  }
  function openMade() {
    const { id } = state.made
    state.made = null
    close()
    openRoom(id)
  }
  function syncMade() {
    const made = state.made
    if (!made || !hasRoom(made.id) || state.step === 'ready') return
    const said = made.title, told = made.others
    const newName = otherName(made) && made.title !== said, newPicks = otherPicks(made) !== '' && made.others !== told
    if (state.step !== 'made') state.made = null
    else if (!newName && !newPicks && watching() && spot() === made.at) openMade()
    else state.step = 'ready'
  }
  const retryMade = () => guard(async () => { await refreshRooms(); syncMade() })

  function openCreate() { reset({ view: 'create', choices: aiChoices(getFriends()), newId: newGroupId() }) }
  function togglePick(key) {
    const i = state.picks.indexOf(key)
    if (i >= 0) state.picks.splice(i, 1); else state.picks.push(key)
  }
  const refill = (old, fresh, keep = []) => {
    const left = new Map(fresh.map(c => [c.key, c]))
    const kept = old.map(c => left.get(c.key) ?? (keep.includes(c.key) ? c : null)).filter(Boolean)
    for (const c of kept) left.delete(c.key)
    return [...kept, ...left.values()]
  }
  onFriends(() => {
    const room = state.view === 'manage' ? getRoom(state.roomId) : null
    if (state.view === 'create') state.choices = refill(state.choices, aiChoices(getFriends()), state.picks)
    if (room) state.addable = refill(state.addable, addableAi(getFriends(), room.members))
  })
  const unanswered = new Map()
  const namesSent = id => [...unanswered].filter(([, sent]) => sent === id).map(([name]) => name)
  const picksSent = new Map()
  const answered = id => { picksSent.delete(id); for (const name of namesSent(id)) unanswered.delete(name) }
  const createProblem = () => createError(state.name, state.picks)
  const submitCreate = () => guard(async (live, at) => {
    const err = createProblem()
    if (err) { state.error = err; return }
    const name = state.name.trim(), id = unanswered.get(name) ?? state.newId, sent = namesSent(id)
    state.newId = id
    unanswered.set(name, id)
    const picks = picksKey(state.picks), before = picksSent.get(id) ?? []
    picksSent.set(id, [...before, picks])
    const made = await api.create(buildCreate(name, state.picks, id)).then(r => ({ id: r?.id, title: name }), e => {
      if (isIdTaken(e) && sent.length) return { id, title: sent.length === 1 ? sent[0] : '', typed: name, picks, before }
      if (isIdTaken(e) && live()) { answered(id); state.newId = newGroupId() }
      throw e
    })
    answered(id)
    await land(live, { ...made, how: 'create', at })
  })

  function refreshPreview() {
    const t = state.target
    state.lead = inviteLead(t)
    state.preview = t?.type === 'friend' ? seedPreview(logOf(t.friend), t.friend?.nick, state.seed) : []
  }
  let cardsSeq = 0
  async function loadCardDefaults() {
    const seq = ++cardsSeq
    let d = null
    try { d = cardDefaultsOf(await api.cardDefaults()) } catch (e) { console.info('[ASN] 讀不到邀請預設張數', String(e?.message ?? e)) }
    if (seq !== cardsSeq || state.view !== 'invite' || state.step !== 'confirm') return
    if (!d) { state.cardsNote = INVITE_CARDS_UNREAD; return }
    if (state.askCards === '') state.askCards = d.ask
    if (state.execCards === '') state.execCards = d.exec
  }
  function openInvite(target) {
    reset({ view: 'invite', target, step: 'confirm', seed: SEED_DEFAULT })
    refreshPreview()
    return loadCardDefaults()
  }
  function setSeed(v) { state.seed = clampSeed(v); refreshPreview() }
  const confirmInvite = () => guard(async live => {
    if (inviteNoteTooLong(state.aiNote) || inviteCardsProblem(state.askCards, state.execCards)) return
    if (state.consent !== true) { state.error = INVITE_CONSENT_NEEDED; return }
    const body = inviteBody(state.target, state.seed, state.aiNote, { ask: state.askCards, exec: state.execCards }, true)
    let res
    try { res = await api.inviteCreate(body) } catch (e) {
      if ((body.ask_cards ?? body.exec_cards) !== undefined && cardsRefused(e) && live()) { state.error = INVITE_CARDS_REFUSED; return }
      throw e
    }
    if (!live()) return
    cardsSeq++
    state.link = inviteView(res)
    state.sentNote = body.ai_note ?? ''
    state.sentCards = sentCards(body)
    state.step = 'link'; state.copied = ''
  })
  async function copyLink(which = 'asn') {
    const line = which === 'line'
    const text = line ? state.link?.lineLink : state.link?.share
    if (!text) return
    const mine = turn, shareWhat = state.link.shareWhat
    state.copied = ''
    let note = ''
    try { await copy(text) } catch (e) {
      console.info('[ASN] 複製邀請連結失敗', line ? 'LINE' : 'ASN', String(e?.message ?? e))
      note = inviteCopyFailed(line ? 'LINE 連結' : shareWhat)
    }
    if (mine !== turn) return
    state.copied = note ? '' : line ? 'line' : 'asn'
    state.note = note
  }
  const revokeInvite = () => guard(async live => {
    if (!state.link?.id) return
    let spent = false
    try { await api.inviteRevoke(state.link.id) } catch (e) {
      if (!/\b(invite_used|not_found)\b/.test(String(e?.message ?? e))) throw e
      spent = true
    }
    if (!live()) return
    state.step = spent ? 'spent' : 'revoked'; state.link = null
  })

  function openJoin(code = '') {
    reset({ view: 'join', input: code, step: 'input' })
    if (code) return lookup(parseInviteInput)
  }
  function pasteInvite(ev) {
    const line = pastedLine(ev?.clipboardData?.getData('text'))
    if (!line) return
    ev.preventDefault()
    state.input = line
  }
  const lookup = (read = pastedInvite) => guard(async (live, at) => {
    const code = read(state.input)
    if (!code) { state.error = '邀請碼看起來不對，請貼上完整的連結或邀請碼。'; return }
    const p = await api.invitePreview(code)
    if (!live()) return
    if (p?.joined === true && typeof p.room_id === 'string' && p.room_id) {
      await land(live, { id: p.room_id, how: 'join', title: String(p.room_name ?? p.name ?? ''), at })
      return
    }
    state.code = code; state.join = previewView(p); state.step = 'preview'
  })
  const acceptInvite = () => guard(async (live, at) => {
    if (!state.code) return
    const r = await api.inviteAccept(state.code)
    await land(live, { id: r?.room_id, how: 'join', title: String(r?.name ?? ''), at })
  })

  function loadManage() {
    const r = getRoom(state.roomId)
    if (!r) { state.members = []; state.addable = []; return }
    const listed = visibleName(r.name) || '未命名的群組'
    if (listed !== state.listName) state.roomName = state.listName = listed
    state.members = memberRows(r.members)
    state.addable = addableAi(getFriends(), r.members)
    state.host = r.is_host === true; state.external = r.external === true
  }
  const onManage = id => state.view === 'manage' && state.roomId === id
  const fetchCards = latestCall({
    fetch: async () => {
      const id = state.roomId
      try { return { id, notes: (await api.noteList(id))?.notes } } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { roomId: id }) }
    },
    apply: ({ id, notes }) => {
      if (!onManage(id)) return
      state.cards = withAiLabels(memberCards(notes), state.members); state.notes = memberNotes(notes); state.cardsNote = ''
      const g = state.grant, now = g && state.cards[g.ref]?.find(c => c.partnerId === g.partnerId)
      if (now) Object.assign(g, { ask: now.ask, exec: now.exec })
    },
    fail: e => {
      console.info('[ASN] 讀成員卡片張數失敗', String(e?.message ?? e))
      if (onManage(e?.roomId)) state.cardsNote = CARDS_LOAD_FAILED
    },
  })
  let cardsAt = null
  const cardsKey = () => { const room = getRoom(state.roomId); return { room, seq: room?.last_seq } }
  const loadCards = () => {
    if (state.view !== 'manage' || !state.roomId) return Promise.resolve()
    cardsAt = cardsKey()
    return fetchCards()
  }
  const syncCards = () => {
    const now = cardsKey()
    return cardsAt?.room === now.room && cardsAt?.seq === now.seq ? Promise.resolve() : loadCards()
  }
  function openManage(roomId, { focusAdd = false } = {}) {
    reset({ view: 'manage', roomId, focusAdd })
    loadManage()
    state.newName = state.roomName
    return loadCards()
  }
  function syncManage() {
    if (state.view !== 'manage' || state.busy) return
    if (!getRoom(state.roomId)) { close(); return }
    const { roomName: before, newName: typed } = state
    loadManage()
    if (typed === before) state.newName = state.roomName
    if (state.removing && !state.members.some(m => m.ref === state.removing)) state.removing = ''
    return syncCards()
  }
  const afterChange = async live => { await refreshRooms(); if (live()) loadManage() }
  function openGrant(member, card) {
    state.grant = { ref: member.ref, who: member.label, partnerId: card.partnerId, aiName: card.name, ask: card.ask, exec: card.exec, kind: 'ask', mode: 'add', count: '', clientId: newClientId() }
    state.error = ''; state.note = ''
  }
  function cancelGrant() { state.grant = null }
  async function recount(id, g) {
    await loadCards()
    const now = onManage(id) && state.grant === g ? state.cards[g.ref]?.find(c => c.partnerId === g.partnerId) : null
    if (now) Object.assign(g, { ask: now.ask, exec: now.exec })
  }
  const submitGrant = () => guard(async live => {
    const g = state.grant
    const id = state.roomId
    if (!g || grantProblem(g)) return
    let res
    try { res = await api.cardGrant(grantBody(id, g)) } catch (e) {
      if (live() && cardsRefused(e)) { state.error = INVITE_CARDS_REFUSED; return }
      if (/\bcards_over_max\b/.test(msgOf(e))) void recount(id, g)
      throw e
    }
    if (!onManage(id) || state.grant !== g) { console.info('[ASN] 補卡完成時畫面已換掉', id); return }
    state.grant = null
    state.note = grantDoneText(g, res)
    await loadCards()
  })
  const canRename = () => {
    const n = visibleName(state.newName)
    return state.host && n !== '' && n !== state.roomName
  }
  const rename = () => guard(async live => {
    if (!canRename()) return
    const name = visibleName(state.newName), before = state.roomName
    await api.rename(state.roomId, name)
    await afterChange(live)
    if (live()) {
      if (state.roomName === before) state.roomName = name
      state.newName = state.roomName
    }
  })
  const addAi = key => guard(async live => { await api.aiAdd(state.roomId, [key]); await afterChange(live) })
  const removeAi = ref => guard(async live => {
    const m = (getRoom(state.roomId)?.members ?? []).find(x => x?.mine === true && x.key === ref)
    if (!m) return
    const gone = await api.aiRemove(state.roomId, m.key).then(() => null, e => e)
    if (gone && groupErrorText(gone) !== groupErrorText('not_found')) throw gone
    await afterChange(live)
    if (gone && getRoom(state.roomId)?.members?.some(x => x?.mine === true && x.key === ref)) throw gone
  })
  const setAllow = (ref, allow) => guard(async live => {
    const m = (getRoom(state.roomId)?.members ?? []).find(x => x?.mine === true && x.key === ref)
    if (!m) return
    await api.allowOthers(state.roomId, m.key, allow === true)
    const row = live() && state.members.find(x => x.ref === ref); if (row) row.allowOthers = allow === true
  })
  function askLeave() { state.leaving = true }
  function cancelLeave() { state.leaving = false }
  const canRemove = m => state.host && m?.kind === 'human' && !m.mine && !m.host && /^x:/.test(String(m.ref ?? ''))
  function askRemove(ref) { if (!web) { state.removing = ref; state.error = ''; state.note = '' } }
  function cancelRemove() { state.removing = '' }
  const removeMember = ref => guard(async live => {
    const m = state.members.find(x => x.ref === ref)
    if (web || !m || !canRemove(m) || state.removing !== ref) return
    try { await api.removeMember(state.roomId, ref) } catch (e) {
      if (groupErrorText(e) === groupErrorText('not_found')) { if (live()) state.removing = ''; await afterChange(live) }
      throw e
    }
    if (live()) state.removing = ''
    await afterChange(live)
    if (live()) state.note = MEMBER_REMOVE_TEXT.done(m.label)
  })
  const isInviter = m => m?.kind === 'human' && !m.mine && /^x:/.test(String(m.ref ?? '')) && state.notes[m.ref]?.invitedByMe === true
  const canEditNote = m => !web && isInviter(m)
  const noteOf = m => (isInviter(m) ? state.notes[m.ref].aiNote : '')
  function openNote(ref) {
    if (!canEditNote(state.members.find(x => x.ref === ref))) return
    state.editingNote = ref; state.noteDraft = state.notes[ref]?.aiNote ?? ''; state.error = ''; state.note = ''
  }
  function cancelNote() { state.editingNote = ''; state.noteDraft = '' }
  const saveNote = ref => guard(async live => {
    const m = state.members.find(x => x.ref === ref)
    const id = state.roomId
    if (!canEditNote(m) || state.editingNote !== ref || inviteNoteTooLong(state.noteDraft)) return
    await api.updateMemberNote(id, ref, cleanInviteNote(state.noteDraft) || null)
    if (live() && state.editingNote === ref) cancelNote()
    if (onManage(id)) await loadCards()
    if (live()) state.note = MEMBER_NOTE_TEXT.done(m.label)
  })
  const leave = () => guard(async live => {
    const id = state.roomId
    await api.leave(id).catch(e => { if (!isNotMember(e)) throw e })
    answered(id)
    await refreshRooms()
    if (live()) close()
  })

  return { state, close, openCreate, togglePick, createProblem, submitCreate, openMade, syncMade, retryMade, openInvite, setSeed, confirmInvite, copyLink, revokeInvite, openJoin, pasteInvite, lookup, acceptInvite, openManage, syncManage, canRename, rename, addAi, removeAi, setAllow, askLeave, cancelLeave, leave, canRemove, askRemove, cancelRemove, removeMember, isInviter, canEditNote, noteOf, openNote, cancelNote, saveNote, loadCards, syncCards, openGrant, cancelGrant, submitGrant, web, INVITE_NOTE }
}