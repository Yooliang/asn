import { latestCall } from '../core/latest-call.mjs'
import { cardsLoadFailedText, grantBody, grantDoneText, grantProblem, memberCards, memberNotes, withAiLabels } from './member-cards.mjs'
import { INVITE_NOTE, MEMBER_NOTE_TEXT, MEMBER_REMOVE_TEXT, SEED_DEFAULT, addableAi, aiChoices, buildCreate, clampSeed, cleanInviteNote, createError, groupErrorText, inviteBody, inviteCopyFailed, inviteLead, inviteNoteTooLong, inviteView, memberRows, parseInviteInput, previewView, seedPreview } from './groups.mjs'

export const VIEWS = ['create', 'invite', 'join', 'manage']
const blank = () => ({
  view: '', busy: false, error: '', note: '',
  name: '', picks: [], choices: [],
  target: null, seed: SEED_DEFAULT, lead: '', preview: [], step: '', link: null, copied: '', aiNote: '', sentNote: '',
  input: '', code: '', join: null,
  roomId: '', roomName: '', newName: '', members: [], addable: [], host: false, external: false, leaving: false, focusAdd: false, removing: '',
  cards: {}, cardsNote: '', grant: null, notes: {}, editingNote: '', noteDraft: '',
})

export function createGroupFlow({ api, copy, openRoom, refreshRooms, getFriends, getRoom, logOf, reactive = x => x, web = false }) {
  const state = reactive(blank())
  const reset = (over = {}) => { Object.assign(state, blank(), over) }
  const fail = e => { state.error = groupErrorText(e, [...state.choices, ...state.addable]); state.busy = false }
  const guard = async fn => {
    if (state.busy) return
    state.busy = true; state.error = ''
    try { await fn() } catch (e) { fail(e) } finally { state.busy = false }
  }
  const close = () => reset()

  // ---------- 建立群組 ----------
  function openCreate() { reset({ view: 'create', choices: aiChoices(getFriends()) }) }
  function togglePick(key) {
    const i = state.picks.indexOf(key)
    if (i >= 0) state.picks.splice(i, 1); else state.picks.push(key)
  }
  const createProblem = () => createError(state.name, state.picks)
  const submitCreate = () => guard(async () => {
    const err = createProblem()
    if (err) { state.error = err; return }
    const r = await api.create(buildCreate(state.name, state.picks))
    const id = r?.id
    await refreshRooms()
    close()
    if (id) openRoom(id)
  })

  // ---------- 邀請別人加入（一對一或群組） ----------
  function refreshPreview() {
    const t = state.target
    state.lead = inviteLead(t)
    state.preview = t?.type === 'friend' ? seedPreview(logOf(t.friend), t.friend?.nick, state.seed) : []
  }
  function openInvite(target) {
    reset({ view: 'invite', target, step: 'confirm', seed: SEED_DEFAULT })
    refreshPreview()
  }
  function setSeed(v) { state.seed = clampSeed(v); refreshPreview() }
  const confirmInvite = () => guard(async () => {
    if (inviteNoteTooLong(state.aiNote)) return
    const body = inviteBody(state.target, state.seed, state.aiNote)
    const res = await api.inviteCreate(body)
    state.link = inviteView(res)
    state.sentNote = body.ai_note ?? ''
    state.step = 'link'; state.copied = ''
  })
  async function copyLink(which = 'asn') {
    const line = which === 'line'
    const text = line ? state.link?.lineLink : state.link?.share
    if (!text) return
    state.copied = ''
    try { await copy(text); state.copied = line ? 'line' : 'asn'; state.note = '' } catch (e) {
      console.info('[ASN] 複製邀請連結失敗', line ? 'LINE' : 'ASN', String(e?.message ?? e))
      state.note = inviteCopyFailed(line ? 'LINE 連結' : state.link.shareWhat)
    }
  }
  const revokeInvite = () => guard(async () => {
    if (!state.link?.id) return
    await api.inviteRevoke(state.link.id)
    state.step = 'revoked'; state.link = null
  })

  // ---------- 加入群組（點連結、貼碼） ----------
  function openJoin(code = '') {
    reset({ view: 'join', input: code, step: 'input' })
    if (code) return lookup()
  }
  const lookup = () => guard(async () => {
    const code = parseInviteInput(state.input)
    if (!code) { state.error = '邀請碼看起來不對，請貼上完整的連結或邀請碼。'; return }
    const p = await api.invitePreview(code)
    if (p?.joined === true && typeof p.room_id === 'string' && p.room_id) {
      await refreshRooms()
      close()
      openRoom(p.room_id)
      return
    }
    state.code = code; state.join = previewView(p); state.step = 'preview'
  })
  const acceptInvite = () => guard(async () => {
    if (!state.code) return
    const r = await api.inviteAccept(state.code)
    const id = r?.room_id
    await refreshRooms()
    close()
    if (id) openRoom(id)
  })

  function loadManage() {
    const r = getRoom(state.roomId)
    if (!r) { state.members = []; state.addable = []; return }
    state.roomName = String(r.name || '未命名的群組')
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
    },
    fail: e => {
      console.info('[ASN] 讀成員卡片張數失敗', String(e?.message ?? e))
      if (onManage(e?.roomId)) state.cardsNote = cardsLoadFailedText(e)
    },
  })
  const loadCards = () => (state.view === 'manage' && state.roomId ? fetchCards() : Promise.resolve())
  function openManage(roomId, { focusAdd = false } = {}) {
    reset({ view: 'manage', roomId, focusAdd })
    loadManage()
    state.newName = state.roomName
    return loadCards()
  }
  const afterChange = async () => { await refreshRooms(); loadManage() }
  function openGrant(member, card) {
    state.grant = { ref: member.ref, who: member.label, partnerId: card.partnerId, aiName: card.name, ask: card.ask, exec: card.exec, kind: 'ask', mode: 'add', count: '' }
    state.error = ''; state.note = ''
  }
  function cancelGrant() { state.grant = null }
  const submitGrant = () => guard(async () => {
    const g = state.grant
    const id = state.roomId
    if (!g || grantProblem(g)) return
    const res = await api.cardGrant(grantBody(id, g))
    if (!onManage(id) || state.grant !== g) { console.info('[ASN] 補卡完成時畫面已換掉', id); return }
    state.grant = null
    state.note = grantDoneText(g, res)
    await loadCards()
  })
  const canRename = () => {
    const n = state.newName.trim()
    return state.host && n !== '' && n !== state.roomName
  }
  const rename = () => guard(async () => {
    if (!canRename()) return
    const id = state.roomId, name = state.newName.trim(), before = state.roomName
    await api.rename(id, name)
    await afterChange()
    if (state.roomId === id) {
      if (state.roomName === before) state.roomName = name
      state.newName = state.roomName
    }
  })
  const addAi = key => guard(async () => { await api.aiAdd(state.roomId, [key]); await afterChange() })
  const removeAi = ref => guard(async () => {
    const m = (getRoom(state.roomId)?.members ?? []).find(x => x?.mine === true && x.key === ref)
    if (!m) return
    await api.aiRemove(state.roomId, m.key); await afterChange()
  })
  const setAllow = (ref, allow) => guard(async () => {
    const m = (getRoom(state.roomId)?.members ?? []).find(x => x?.mine === true && x.key === ref)
    if (!m) return
    await api.allowOthers(state.roomId, m.key, allow === true)
    const row = state.members.find(x => x.ref === ref); if (row) row.allowOthers = allow === true
  })
  function askLeave() { state.leaving = true }
  function cancelLeave() { state.leaving = false }
  const canRemove = m => state.host && m?.kind === 'human' && !m.mine && !m.host && /^x:/.test(String(m.ref ?? ''))
  function askRemove(ref) { if (!web) { state.removing = ref; state.error = ''; state.note = '' } }
  function cancelRemove() { state.removing = '' }
  const removeMember = ref => guard(async () => {
    const m = state.members.find(x => x.ref === ref)
    if (web || !m || !canRemove(m) || state.removing !== ref) return
    try { await api.removeMember(state.roomId, ref) } catch (e) {
      if (groupErrorText(e) === groupErrorText('not_found')) { state.removing = ''; await afterChange() }
      throw e
    }
    state.removing = ''
    await afterChange()
    state.note = MEMBER_REMOVE_TEXT.done(m.label)
  })
  const isInviter = m => m?.kind === 'human' && !m.mine && /^x:/.test(String(m.ref ?? '')) && state.notes[m.ref]?.invitedByMe === true
  const canEditNote = m => !web && isInviter(m)
  const noteOf = m => (isInviter(m) ? state.notes[m.ref].aiNote : '')
  function openNote(ref) {
    if (!canEditNote(state.members.find(x => x.ref === ref))) return
    state.editingNote = ref; state.noteDraft = state.notes[ref]?.aiNote ?? ''; state.error = ''; state.note = ''
  }
  function cancelNote() { state.editingNote = ''; state.noteDraft = '' }
  const saveNote = ref => guard(async () => {
    const m = state.members.find(x => x.ref === ref)
    const id = state.roomId
    if (!canEditNote(m) || state.editingNote !== ref || inviteNoteTooLong(state.noteDraft)) return
    await api.updateMemberNote(id, ref, cleanInviteNote(state.noteDraft) || null)
    if (!onManage(id)) return
    cancelNote()
    await loadCards()
    state.note = MEMBER_NOTE_TEXT.done(m.label)
  })
  const leave = () => guard(async () => {
    await api.leave(state.roomId)
    await refreshRooms()
    close()
  })

  return { state, close, openCreate, togglePick, createProblem, submitCreate, openInvite, setSeed, confirmInvite, copyLink, revokeInvite, openJoin, lookup, acceptInvite, openManage, canRename, rename, addAi, removeAi, setAllow, askLeave, cancelLeave, leave, canRemove, askRemove, cancelRemove, removeMember, isInviter, canEditNote, noteOf, openNote, cancelNote, saveNote, loadCards, openGrant, cancelGrant, submitGrant, web, INVITE_NOTE }
}