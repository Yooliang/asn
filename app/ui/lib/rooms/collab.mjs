import { msgOf } from '../notice/plain-errors.mjs'
import { makeGroupActApi } from '../core/tauri.mjs'
import { newClientId } from '../core/client-id.mjs'
import { agoText } from '../account/cloud-invite.mjs'
import { initial } from '../chat/text.mjs'
import { GROUP_FAIL_TEXT, cardsRefused, groupErrorText } from './groups.mjs'
import { CARD_LIMIT_TEXT, cardRoomText } from './card-limit.mjs'
import { t } from '../i18n/t.mjs'
import { visibleName } from '../partner/partner-name.mjs'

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
  grantOk: (name, ai, kind, n) => `幫 ${name} 對「${ai}」補了${KIND_LABEL[kind] ?? ''} ${n} 張。`,
  grantBefore: (name, ai, kind, n) => `剛才那次其實已經補好了：幫 ${name} 對「${ai}」補了${KIND_LABEL[kind] ?? ''} ${n} 張。這次改的沒有再補，要多補請再按一次「補卡」。`,
  grantCancel: '取消',
  grantSubmit: '補卡',
  noRoom: '你們現在沒有同在一個有這個 AI 的群組，補不了。',
  readFailed: '讀不到協作的資料，請稍後再試。',
  refreshFailed: '補好了，但清單沒能重新整理，晚點再回來看。',
  noDefaults: '目前讀不到你的預設額度，晚點再試；讀不到的這段時間，別人第一次問你的 AI 時照系統原本的張數開始算。',
  badDefault: CARD_LIMIT_TEXT.defaultBad,
  badCount: '補卡張數要是 1 以上的整數。',
  grantRefused: '補卡張數要是 1 以上、不超過卡片上限的整數，請改小一點再補。',
  findRefused: '要找的名字太長了，請改短一點再找。',
})

const KIND_LABEL = { ask: '詢問卡', exec: '執行卡' }
const KIND_TEXT = { ask: COLLAB_TEXT.ask, exec: COLLAB_TEXT.exec }
const count = v => (Number.isInteger(v) && v >= 0 ? v : null)
const FIND_FAILED = '[ASN] 找人補卡失敗'
const refusedOr = (e, text) => (/\bbad_request\b/.test(msgOf(e)) ? text : groupErrorText(e))

export function emptyText(kinds) {
  const k = Array.isArray(kinds) ? kinds.filter(x => x === 'ask' || x === 'exec') : []
  if (k.length === 2) return '詢問卡、執行卡都用完了'
  return k.length === 1 ? `${KIND_TEXT[k[0]]}用完了` : ''
}

export function emptyRowView(r, now = Date.now(), i = 0) {
  const name = visibleName(r?.name) || '朋友'
  const ai = typeof r?.ai_name === 'string' && r.ai_name ? r.ai_name : 'AI'
  const ago = r?.empty_at ? agoText(r.empty_at, now) : ''
  return {
    key: `${r?.member || `n${i}`}|${r?.partner_id ?? ''}`,
    name, ai,
    initial: initial(name),
    line: `${name} · 問「${ai}」`,
    state: [emptyText(r?.empty), ago].filter(Boolean).join(' · '),
    member: r?.member ?? '', partner: r?.partner_id ?? '', room: r?.room ?? null,
    kind: Array.isArray(r?.empty) && r.empty[0] === 'exec' ? 'exec' : 'ask', now: { ask: count(r?.ask), exec: count(r?.exec) },
  }
}

export const COLLAB_POLL_MS = 60_000

export const newCollabState = () => ({
  loaded: false, error: '', listError: '',
  ask: null, exec: null, saved: null, saving: false, saveMsg: '', saveError: '', defaultError: '',
  rows: [],
  q: '', found: null, finding: false, findError: '',
  grant: null, grantMsg: '',
})

const grantDefault = (state, kind) => Math.max(1, count(state.saved?.[kind]) ?? 1)

export function createCollab({ state, api = makeGroupActApi(), now = () => Date.now(), log = console.info }) {
  let findSeq = 0, grants = 0, saves = 0

  async function load({ refresh = false, quiet = false } = {}) {
    if (quiet && (!state.loaded || state.grant || state.saving)) return
    await Promise.all([loadList({ refresh, quiet }), quiet ? refind() : null])
  }

  async function loadList({ refresh, quiet }) {
    const since = { grants, saves }
    if (!refresh && !quiet) { state.error = ''; state.loaded = false }
    if (!quiet) state.listError = ''
    try {
      const r = await api.act('group_card_empty_list', {})
      const granted = since.grants !== grants, saved = since.saves !== saves
      if (quiet && (state.grant || granted || saved)) return
      state.error = ''
      state.listError = ''
      if (!granted) state.rows = (Array.isArray(r?.rows) ? r.rows : []).map((x, i) => emptyRowView(x, now(), i))
      if (!saved) takeDefaults(r?.defaults)
    } catch (e) {
      log('[ASN] 讀不到協作清單', msgOf(e))
      if (quiet) return
      const t = groupErrorText(e)
      if (refresh && state.loaded) state.listError = COLLAB_TEXT.refreshFailed
      else state.error = t === GROUP_FAIL_TEXT ? COLLAB_TEXT.readFailed : t
    }
    state.loaded = true
  }

  const touched = kind => state.saved !== null && state[kind] !== state.saved[kind]
  const dirty = () => touched('ask') || touched('exec')

  function takeDefaults(d) {
    const ask = count(d?.ask), exec = count(d?.exec)
    const keep = { ask: touched('ask'), exec: touched('exec') }
    state.saved = ask === null || exec === null ? null : { ask, exec }
    if (!keep.ask) state.ask = ask
    if (!keep.exec) state.exec = exec
  }

  function setDefault(kind, raw) {
    if (kind !== 'ask' && kind !== 'exec') return false
    const text = String(raw ?? '').trim()
    const n = Number(text)
    state.saveMsg = ''
    state.saveError = ''
    if (!text || count(n) === null) {
      state.defaultError = COLLAB_TEXT.badDefault
      if (state.saved) state[kind] = state.saved[kind]
      return false
    }
    state.defaultError = ''
    state[kind] = n
    return true
  }

  async function saveDefaults() {
    if (state.saving || count(state.ask) === null || count(state.exec) === null) return false
    state.saving = true; state.saveMsg = ''; state.saveError = ''
    try {
      if (touched('ask') !== touched('exec')) {
        const latest = (await api.act('group_card_empty_list', {}))?.defaults
        if (count(latest?.ask) === null || count(latest?.exec) === null) { state.saveError = COLLAB_TEXT.readFailed; return false }
        takeDefaults(latest)
      }
      const r = await api.act('group_card_default_set', { ask: state.ask, exec: state.exec })
      saves++
      state.saved = { ask: count(r?.ask) ?? state.ask, exec: count(r?.exec) ?? state.exec }
      state.ask = state.saved.ask; state.exec = state.saved.exec
      state.saveMsg = COLLAB_TEXT.saved
      return true
    } catch (e) {
      log('[ASN] 存不了預設可用額度', msgOf(e))
      state.saveError = cardsRefused(e) ? COLLAB_TEXT.badDefault : groupErrorText(e)
      return false
    } finally {
      state.saving = false
    }
  }

  const foundRows = people => people.flatMap(h => (Array.isArray(h?.cards) ? h.cards : []).map(c => {
    const name = visibleName(h.name) || '朋友'
    const ai = typeof c?.ai_name === 'string' && c.ai_name ? c.ai_name : 'AI'
    return {
      key: `${c.member}|${c.partner_id}`,
      name, ai,
      initial: initial(name),
      line: `${name} · 問「${ai}」`,
      state: `${COLLAB_TEXT.ask} ${c.ask ?? '-'} 張、${COLLAB_TEXT.exec} ${c.exec ?? '-'} 張`,
      member: c.member ?? '', partner: c.partner_id, room: c.room ?? null,
      kind: c.exec === 0 && c.ask !== 0 ? 'exec' : 'ask', now: { ask: count(c.ask), exec: count(c.exec) },
    }
  }))

  async function find(raw) {
    const q = String(raw ?? '').trim()
    const seq = ++findSeq
    state.q = String(raw ?? '')
    state.findError = ''
    state.found = null
    if (!q) { state.finding = false; return }
    state.finding = true
    try {
      const r = await api.act('group_card_find', { q })
      if (seq !== findSeq) return
      state.found = foundRows(Array.isArray(r?.people) ? r.people : [])
    } catch (e) {
      if (seq !== findSeq) return
      log(FIND_FAILED, msgOf(e))
      state.findError = refusedOr(e, COLLAB_TEXT.findRefused)
    } finally {
      if (seq === findSeq) state.finding = false
    }
  }

  async function refind() {
    const q = state.q.trim(), seq = findSeq
    if (!q || state.found === null || state.finding) return
    try {
      const r = await api.act('group_card_find', { q })
      if (seq === findSeq && !state.grant) state.found = foundRows(Array.isArray(r?.people) ? r.people : [])
    } catch (e) { log(FIND_FAILED, msgOf(e)) }
  }

  function openGrant(row) {
    if (!row) return
    const kind = row.kind === 'exec' ? 'exec' : 'ask'
    state.grantMsg = ''
    state.grant = { row, kind, count: grantDefault(state, kind), clientId: newClientId(), busy: false, error: '' }
  }
  function setGrant(field, v) {
    if (!state.grant || state.grant.busy) return
    if (field === 'kind' && (v === 'ask' || v === 'exec') && v !== state.grant.kind) { state.grant.kind = v; state.grant.count = grantDefault(state, v) }
    if (field === 'count') state.grant.count = Number(String(v ?? '').trim() || NaN)
    state.grant.error = ''
  }
  const typeDefault = (kind, raw) => { if (count(Number(String(raw ?? '').trim() || NaN)) !== null) setDefault(kind, raw) }
  const typeGrant = raw => { if (Number(raw) >= 1 && Number.isInteger(Number(raw))) setGrant('count', raw) }
  const closeGrant = () => { state.grant = null }

  async function recount(g) {
    try {
      const r = await api.act('group_card_find', { q: g.row.name })
      const now = foundRows(Array.isArray(r?.people) ? r.people : []).find(x => x.key === g.row.key)?.now
      if (now) g.row = { ...g.row, now }
    } catch (e) { log('[ASN]', t('cards.recount_failed', { why: msgOf(e) })) }
  }
  const grantRoom = () => (state.grant ? cardRoomText(state.grant.row.now?.[state.grant.kind]) : '')

  async function submitGrant() {
    const g = state.grant
    if (!g || g.busy) return false
    if (!g.row.room) { g.error = COLLAB_TEXT.noRoom; return false }
    const n = g.count
    if (!Number.isInteger(n) || n < 1) { g.error = COLLAB_TEXT.badCount; return false }
    grants++
    g.busy = true; g.error = ''
    try {
      const r = await api.act('group_card_grant', { room: g.row.room, member: g.row.member, ai: g.row.partner, kind: g.kind, count: n, client_id: g.clientId })
      state.grant = null
      const other = r?.repeat === true && (r.kind !== g.kind || r.count !== n)
      state.grantMsg = other ? COLLAB_TEXT.grantBefore(g.row.name, g.row.ai, r.kind, r.count) : COLLAB_TEXT.grantOk(g.row.name, g.row.ai, g.kind, n)
      await load({ refresh: true })
      if (state.q.trim()) await find(state.q)
      return true
    } catch (e) {
      log('[ASN] 補卡失敗', msgOf(e))
      g.error = cardsRefused(e) ? COLLAB_TEXT.grantRefused : groupErrorText(e)
      if (/\bcards_over_max\b/.test(msgOf(e))) void recount(g)
      return false
    } finally {
      g.busy = false
    }
  }

  return { load, dirty, setDefault, typeDefault, saveDefaults, find, openGrant, setGrant, typeGrant, closeGrant, grantRoom, submitGrant }
}
