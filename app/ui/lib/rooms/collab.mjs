import { msgOf } from '../notice/plain-errors.mjs'
import { makeGroupActApi } from '../core/tauri.mjs'
import { agoText } from '../account/cloud-invite.mjs'
import { groupErrorText } from './groups.mjs'

export const CARD_MAX = 99
export const CARD_FIND_MAX = 40

export const COLLAB_TEXT = Object.freeze({
  defaultsTitle: '別人用你的 AI：預設可用額度',
  defaultsNote: '別人第一次問你的 AI 時，用這個張數開始算；你邀請人時，張數也先帶這兩個數字。',
  defaultsAfter: '改了只影響之後才開始用你 AI 的人；已經在用的人，張數不變。',
  ask: '詢問卡',
  exec: '執行卡',
  save: '存檔',
  saved: '已存檔。',
  emptyTitle: '用完了、需要補',
  findLabel: '找人補卡（還沒用完的也可以）',
  findPlaceholder: '輸入名字',
  findNone: '找不到跟你在同一個群組、叫這個名字的人。',
  noneEmpty: '目前沒有人用完卡片',
  grant: '補卡',
  grantTitle: name => `幫 ${name} 補卡`,
  grantAi: ai => `對「${ai}」`,
  grantKind: '補哪一種卡',
  grantCount: '張數',
  grantOk: '補好了。',
  grantCancel: '取消',
  grantSubmit: '補卡',
  noRoom: '你們現在沒有同在一個有這個 AI 的群組，補不了。',
  readFailed: '讀不到協作的資料，請稍後再試。',
  overMax: `補完會超過上限 ${CARD_MAX} 張，請少補一點。`,
  badCount: `張數要是 0 到 ${CARD_MAX} 的整數。`,
})

const KIND_TEXT = { ask: COLLAB_TEXT.ask, exec: COLLAB_TEXT.exec }
const count = v => (Number.isInteger(v) && v >= 0 && v <= CARD_MAX ? v : null)

export function emptyText(kinds) {
  const k = Array.isArray(kinds) ? kinds.filter(x => x === 'ask' || x === 'exec') : []
  if (k.length === 2) return '詢問卡、執行卡都用完了'
  return k.length === 1 ? `${KIND_TEXT[k[0]]}用完了` : ''
}

export function emptyRowView(r, now = Date.now()) {
  const name = typeof r?.name === 'string' && r.name ? r.name : '朋友'
  const ai = typeof r?.ai_name === 'string' && r.ai_name ? r.ai_name : 'AI'
  const ago = r?.empty_at ? agoText(r.empty_at, now) : ''
  return {
    key: `${r?.member ?? ''}|${r?.partner_id ?? ''}`,
    name, ai,
    initial: [...name][0] ?? '?',
    line: `${name} · 問「${ai}」`,
    state: [emptyText(r?.empty), ago].filter(Boolean).join(' · '),
    member: r?.member ?? '', partner: r?.partner_id ?? '', room: r?.room ?? null,
    kind: Array.isArray(r?.empty) && r.empty[0] === 'exec' ? 'exec' : 'ask',
  }
}

export function grantErrorText(raw) {
  const s = msgOf(raw)
  if (/\bcards_over_max\b/.test(s)) return COLLAB_TEXT.overMax
  return groupErrorText(raw)
}

export const newCollabState = () => ({
  loaded: false, error: '',
  ask: null, exec: null, saved: null, saving: false, saveMsg: '', saveError: '',
  rows: [],
  q: '', found: null, finding: false, findError: '',
  grant: null,
})

export function createCollab({ state, api = makeGroupActApi(), now = () => Date.now(), log = console.info }) {
  async function load() {
    state.error = ''
    try {
      const r = await api.act('group_card_empty_list', {})
      state.rows = (Array.isArray(r?.rows) ? r.rows : []).map(x => emptyRowView(x, now()))
      const d = r?.defaults ?? {}
      state.ask = count(d.ask); state.exec = count(d.exec)
      state.saved = state.ask === null || state.exec === null ? null : { ask: state.ask, exec: state.exec }
    } catch (e) {
      log('[ASN] 讀不到協作清單', msgOf(e))
      state.error = groupErrorText(e) || COLLAB_TEXT.readFailed
    }
    state.loaded = true
  }

  const dirty = () => state.saved !== null && (state.ask !== state.saved.ask || state.exec !== state.saved.exec)

  function setDefault(kind, raw) {
    const n = Math.min(CARD_MAX, Math.max(0, Math.trunc(Number(raw))))
    if (!Number.isFinite(n) || (kind !== 'ask' && kind !== 'exec')) return
    state[kind] = n
    state.saveMsg = ''
  }

  async function saveDefaults() {
    if (state.saving || count(state.ask) === null || count(state.exec) === null) return false
    state.saving = true; state.saveMsg = ''; state.saveError = ''
    try {
      const r = await api.act('group_card_default_set', { ask: state.ask, exec: state.exec })
      state.saved = { ask: count(r?.ask) ?? state.ask, exec: count(r?.exec) ?? state.exec }
      state.saveMsg = COLLAB_TEXT.saved
      return true
    } catch (e) {
      log('[ASN] 存不了預設可用額度', msgOf(e))
      state.saveError = groupErrorText(e)
      return false
    } finally {
      state.saving = false
    }
  }

  async function find(raw) {
    const q = String(raw ?? '').trim()
    state.q = String(raw ?? '')
    state.findError = ''
    if (!q) { state.found = null; return }
    if ([...q].length > CARD_FIND_MAX) { state.findError = groupErrorText('bad_request'); return }
    state.finding = true
    try {
      const r = await api.act('group_card_find', { q })
      state.found = (Array.isArray(r?.people) ? r.people : []).flatMap(h => (Array.isArray(h?.cards) ? h.cards : []).map(c => ({
        key: `${h.member}|${c.partner_id}`,
        name: h.name || '朋友', ai: c.ai_name || 'AI',
        initial: [...(h.name || '朋友')][0],
        line: `${h.name || '朋友'} · 問「${c.ai_name || 'AI'}」`,
        state: `${COLLAB_TEXT.ask} ${c.ask ?? '-'} 張、${COLLAB_TEXT.exec} ${c.exec ?? '-'} 張`,
        member: h.member, partner: c.partner_id, room: c.room ?? null, kind: c.ask === 0 ? 'ask' : (c.exec === 0 ? 'exec' : 'ask'),
      })))
    } catch (e) {
      log('[ASN] 找人補卡失敗', msgOf(e))
      state.findError = groupErrorText(e)
      state.found = null
    } finally {
      state.finding = false
    }
  }

  function openGrant(row) {
    if (!row) return
    const kind = row.kind === 'exec' ? 'exec' : 'ask'
    state.grant = { row, kind, count: count(state[kind]) ?? 1, busy: false, error: '', done: '' }
  }
  function setGrant(field, v) {
    if (!state.grant || state.grant.busy) return
    if (field === 'kind' && (v === 'ask' || v === 'exec')) state.grant.kind = v
    if (field === 'count') state.grant.count = Number(v)
    state.grant.error = ''
  }
  const closeGrant = () => { state.grant = null }

  async function submitGrant() {
    const g = state.grant
    if (!g || g.busy) return false
    if (!g.row.room) { g.error = COLLAB_TEXT.noRoom; return false }
    const n = Number(g.count)
    if (!Number.isInteger(n) || n < 1 || n > CARD_MAX) { g.error = COLLAB_TEXT.badCount; return false }
    g.busy = true; g.error = ''
    try {
      await api.act('group_card_grant', { room: g.row.room, member: g.row.member, ai: g.row.partner, kind: g.kind, count: n })
      state.grant = null
      await load()
      if (state.q.trim()) await find(state.q)
      return true
    } catch (e) {
      log('[ASN] 補卡失敗', msgOf(e))
      g.error = grantErrorText(e)
      return false
    } finally {
      if (state.grant) state.grant.busy = false
    }
  }

  return { load, dirty, setDefault, saveDefaults, find, openGrant, setGrant, closeGrant, submitGrant }
}
