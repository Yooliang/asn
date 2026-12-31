import { CLOUD_SKILL_URL, cloudErrorText } from './cloud-invite.mjs'
import { ALPHABET_RE, CLAIMED_TEXT, CLAIM_PLATFORM, PEEK_KINDS, STALE_CODE, UNKNOWN_KIND_TEXT, claimedOf, doneText, joinedOf, logUnknownKind } from './host-approve.mjs'
import { createCloudChannels } from './cloud-channels.mjs'
import { ADD_TEXT, createAddDevice } from './add-device.mjs'
import { copyText, readClipboard } from '../rooms/groups.mjs'
import { RELAY_URL } from '../../vendor/relay-url.mjs'
import { t } from '../i18n/t.mjs'

export const CODE_LEN = 8
const CODE_CHAR = /[A-HJ-NP-Z2-9]/

export const CLAIM_TEXT = Object.freeze({
  button: '配對',
  title: '配對雲端',
  introLead: product => `把這段話貼給你的${product ? `雲端 ${product}` : '雲端代理'}，它會照著做，然後給你一組 8 碼設備碼。`,
  paste: `請閱讀並照著做，加入我的 ASN：${CLOUD_SKILL_URL}\nASN 後端網址：${RELAY_URL}\n拿到 8 碼設備碼後告訴我。連不到時把被擋的主機講給我聽。`,
  copy: '複製',
  copied: '已複製',
  copyFail: '複製沒有成功，請手動選取後複製',
  next: '下一步',
  prev: '上一步',
  read: '貼上',
  finish: '完成',
  readFail: '讀不到剪貼簿，請直接在格子裡貼上',
  noCode: '剪貼簿裡沒有設備碼。請先複製雲端代理給你的那一組，或直接在格子裡貼上',
  lead: account => `輸入雲端代理在對話裡給你的 8 碼設備碼，可以整組直接貼上。配對好，這個雲端就歸「${account}」這個帳號。`,
  safety: '設備碼 10 分鐘內有效、只能用一次。只輸入你剛請自己的雲端代理申請時拿到的設備碼，別人傳給你的不要輸入。',
  boxes: '設備碼',
  box: i => `設備碼第 ${i + 1} 碼`,
  checking: '正在確認設備碼…',
  joining: '配對中…',
  confirmLead: '有一個雲端代理用這組設備碼申請加入。核對下面的資料，確定是你剛剛請它申請的那一個，再按「完成」。',
  rowName: '代理名稱',
  rowClaimed: '代理自報',
  rowTarget: '配對到',
  claimedNote: CLAIMED_TEXT.note,
  claimedExisting: CLAIMED_TEXT.existing('完成'),
  claimedNew: CLAIMED_TEXT.fresh('完成'),
  claimedNone: CLAIMED_TEXT.none('完成'),
  mismatch: CLAIMED_TEXT.mismatch,
  leadAdd: '輸入雲端代理在對話裡給你的 8 碼設備碼，可以整組直接貼上。下一步會顯示代理自報的帳號，核對後按「完成」才綁定。',
  rowTime: '申請時間',
  nameNote: '名稱是對方自己填的，不代表它的身分。',
  noName: '（沒有填名稱）',
  only: '只加入你剛剛請它申請的那一個；不是的話按「上一步」，這組設備碼不會被用掉。',
  ago: m => (m < 1 ? '剛剛' : `${m} 分鐘前`),
  gone: '這組設備碼剛才還有效，現在已經過期、被用掉，或被別人加走了。你還沒有加入任何東西，請雲端代理重新給你一組。',
  changed: '這組設備碼對應的申請和你剛才看到的不是同一筆，所以沒有加入。請雲端代理重新給你一組，再核對一次。',
  host: '這組設備碼是一台主機申請的，不是雲端代理，不能配對到雲端欄。請改用雲端代理給你的設備碼。',
  noAccount: '不知道要配對到哪個帳號，請關掉後從帳號卡的「＋雲端代理」再開一次。',
  cancel: '取消',
})

export const claimTargetOf = bind => (bind ? `${CLAIM_PLATFORM[bind.vendor] ?? bind.vendor} 帳號「${bind.account}」` : '')
export const requestAgeMin = (req, nowMs) => (req && Number.isFinite(req.ageS) ? Math.max(0, Math.floor((req.ageS + Math.max(0, nowMs - req.at) / 1000) / 60)) : null)

export const CLOUD_NAME_PREFIX = Object.freeze({ claude: 'Claude 雲端', codex: 'Codex 雲端', gemini: 'Gemini 雲端', grok: 'Grok 雲端', muse: 'Muse 雲端' })
const NAME_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function cloudNameOf(vendor, rand = n => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  const tail = [...rand(4)].map(b => NAME_CHARS[b % NAME_CHARS.length]).join('')
  return `${CLOUD_NAME_PREFIX[vendor] ?? '雲端'}-${tail}`
}

export const emptyBoxes = () => Array(CODE_LEN).fill('')

export const codeChars = text => [...String(text ?? '').toUpperCase()].filter(c => CODE_CHAR.test(c))

const CODE_IN_TEXT = /(?:^|[^A-Z0-9])([A-HJ-NP-Z2-9]{4})[ \t]*[-‐‑–—－][ \t]*([A-HJ-NP-Z2-9]{4})(?![A-Z0-9])/

export function codeOfText(text) {
  const m = CODE_IN_TEXT.exec(String(text ?? '').toUpperCase())
  return m ? [...m[1], ...m[2]] : codeChars(text)
}

export const hasClaimCode = text => {
  const upper = String(text ?? '').toUpperCase()
  return CODE_IN_TEXT.test(upper) || ALPHABET_RE.test(upper.replace(/\s+/g, ''))
}

export function typedOf(old, value) {
  const v = String(value ?? ''), o = String(old ?? '')
  if (!o || v.length <= o.length) return v === o ? '' : v
  if (v.startsWith(o)) return v.slice(o.length)
  if (v.endsWith(o)) return v.slice(0, v.length - o.length)
  return v
}

export function putChars(boxes, at, text) {
  const chars = codeOfText(text)
  const next = boxes.slice(0, CODE_LEN)
  while (next.length < CODE_LEN) next.push('')
  if (!chars.length) return { boxes: next, focus: at, changed: false }
  let i = chars.length >= CODE_LEN ? 0 : Math.max(0, Math.min(at, CODE_LEN - 1))
  for (const c of chars) { if (i >= CODE_LEN) break; next[i++] = c }
  return { boxes: next, focus: Math.min(i, CODE_LEN - 1), changed: true }
}

export function backKey(boxes, at) {
  const next = boxes.slice()
  if (next[at]) { next[at] = ''; return { boxes: next, focus: at } }
  const prev = Math.max(0, at - 1)
  next[prev] = ''
  return { boxes: next, focus: prev }
}

export const claimCodeOf = boxes => (boxes.length === CODE_LEN && boxes.every(c => c && CODE_CHAR.test(c)) ? boxes.slice(0, 4).join('') + '-' + boxes.slice(4).join('') : '')

export function readPeek(r) {
  if (!PEEK_KINDS.has(r?.kind)) {
    logUnknownKind(r)
    return { unknown: true, cloud: false, label: '', ageS: null }
  }
  const age = Number(r?.age_s)
  return { cloud: r?.kind === 'cloud', label: typeof r?.name === 'string' ? r.name : '', ageS: Number.isFinite(age) && age >= 0 ? Math.floor(age) : null, ...(r?.kind === 'cloud' ? claimedOf(r) : {}), ...joinedOf(r) }
}

export function cleanBind(b) {
  const vendor = typeof b?.vendor === 'string' ? b.vendor.trim() : ''
  const account = typeof b?.account === 'string' ? b.account.trim().toLowerCase() : ''
  return vendor && account ? { vendor, account } : null
}

export const cleanVendor = v => { const vendor = typeof v === 'string' ? v.trim().toLowerCase() : typeof v?.vendor === 'string' ? v.vendor.trim().toLowerCase() : ''; return /^[a-z]{2,20}$/.test(vendor) ? vendor : '' }
export const sameAccount = (a, b) => Boolean(a && b && a.vendor === b.vendor && a.account === b.account)
export const claimMismatch = (bind, vendor, claimed) => Boolean(claimed && ((bind && !sameAccount(bind, claimed)) || (!bind && vendor && claimed.vendor !== vendor)))
export const joinedElsewhere = (bind, vendor, joined) => (claimMismatch(bind, vendor, joined.account) || (bind && !joined.account) ? t('device.code_joined_elsewhere', { name: joined.name || joined.id }) : '')
export const claimTarget = (bind, claimed) => bind ?? claimed ?? null

export function createCloudClaim({ api, reactive = globalThis.Vue?.reactive ?? (o => o), onDone = () => {}, nameOf = cloudNameOf, now = () => Date.now(), copy = copyText, read = readClipboard, status, cloudAdd = true }) {
  const s = reactive({ open: false, page: 'intro', copied: false, copyFail: '', boxes: emptyBoxes(), focus: 0, stage: 'code', msg: '', bind: null, vendor: '', req: null, joinedText: '' })
  let ask = 0
  const failed = new Map()
  const reset = () => { ask++; failed.clear(); Object.assign(s, { page: 'intro', copied: false, copyFail: '', boxes: emptyBoxes(), focus: 0, stage: 'code', msg: '', req: null, joinedText: '' }) }
  const restart = msg => { ask++; failed.clear(); Object.assign(s, { boxes: emptyBoxes(), focus: 0, stage: 'code', msg, req: null }) }
  const next = () => { if ((s.bind || s.vendor) && s.stage !== 'joining') s.page = 'code' }
  const prev = () => {
    if (s.stage === 'joining') return
    if (s.stage === 'confirm') restart('')
    else s.page = 'intro'
  }
  async function copyPaste() {
    try {
      await copy(CLAIM_TEXT.paste)
      Object.assign(s, { copied: true, copyFail: '' })
    } catch (e) {
      console.info('[ASN] 複製給雲端代理的話失敗', String(e?.message ?? e))
      Object.assign(s, { copied: false, copyFail: CLAIM_TEXT.copyFail })
    }
  }
  const show = bind => { reset(); s.bind = cleanBind(bind); s.vendor = s.bind?.vendor ?? cleanVendor(bind); s.msg = s.bind || s.vendor ? '' : CLAIM_TEXT.noAccount; s.open = true }
  const close = () => { reset(); s.bind = null; s.vendor = ''; s.open = false }
  const hide = () => { if (s.stage !== 'joining') close() }
  const editable = () => s.stage !== 'joining'

  async function pasteCode() {
    if (!s.open || !editable()) return
    const mine = ask
    let text
    try {
      text = String((await read()) ?? '')
    } catch (e) {
      console.info('[ASN] 讀剪貼簿失敗', String(e?.message ?? e))
      if (mine === ask) s.msg = CLAIM_TEXT.readFail
      return
    }
    if (mine !== ask) return
    if (!hasClaimCode(text)) { s.msg = CLAIM_TEXT.noCode; return }
    input(s.focus, text)
  }

  function showJoined(joined) {
    const other = joinedElsewhere(s.bind, s.vendor, joined)
    if (other) { restart(other); return }
    Object.assign(s, { stage: 'joined', req: null, joinedText: doneText({ cloud: true, ...joined, list: ADD_TEXT.listName }) })
    onDone(joined)
  }

  async function pair() {
    const code = claimCodeOf(s.boxes)
    if (!code || !editable()) return
    if (!s.bind && !s.vendor) { s.msg = CLAIM_TEXT.noAccount; return }
    const mine = ++ask
    s.stage = 'checking'; s.msg = ''
    try {
      const req = readPeek(await api.peek(code))
      if (mine !== ask) return
      if (req.unknown) { s.msg = UNKNOWN_KIND_TEXT; s.stage = 'code'; return }
      if (!req.cloud) { s.msg = CLAIM_TEXT.host; failed.set(code, s.msg); s.stage = 'code'; return }
      if (req.joined) { showJoined(req.joined); return }
      s.req = { code, label: req.label, ageS: req.ageS, at: now(), ...(req.claimed ? { claimed: req.claimed, accountState: req.accountState } : {}) }
      s.stage = 'confirm'
    } catch (e) {
      if (mine !== ask) return
      s.msg = cloudErrorText(e); if (STALE_CODE.test(s.msg)) failed.set(code, s.msg); s.stage = 'code'
    }
  }

  async function join() {
    const seen = s.req
    if (s.stage !== 'confirm' || !seen || (!s.bind && !s.vendor)) return
    if (claimMismatch(s.bind, s.vendor, seen.claimed)) { s.msg = CLAIM_TEXT.mismatch; return }
    const mine = ++ask
    s.stage = 'joining'; s.msg = ''
    try {
      let again
      try { again = readPeek(await api.peek(seen.code)) } catch (e) { if (STALE_CODE.test(String(e?.message ?? e))) { if (mine === ask) restart(CLAIM_TEXT.gone); return } throw e }
      if (mine !== ask) return
      if (again.cloud && again.joined) { showJoined(again.joined); return }
      const claimedChanged = Boolean(again.claimed) !== Boolean(seen.claimed) || (again.claimed && !sameAccount(again.claimed, seen.claimed))
      if (!again.cloud || again.label !== seen.label || claimedChanged || again.accountState !== seen.accountState) { restart(CLAIM_TEXT.changed); return }
      const target = claimTarget(s.bind, seen.claimed)
      const r = await api.claim(seen.code, nameOf(target?.vendor ?? s.vendor), target)
      if (mine === ask) close()
      onDone(r)
    } catch (e) {
      if (mine !== ask) return
      s.msg = cloudErrorText(e); s.stage = 'code'; s.req = null
    }
  }

  function input(at, text) {
    if (!editable()) return
    const r = putChars(s.boxes, at, text)
    if (!r.changed) return
    s.boxes = r.boxes; s.focus = r.focus; s.req = null
    const code = claimCodeOf(s.boxes)
    if (failed.has(code)) { ask++; s.stage = 'code'; s.msg = failed.get(code); return }
    if (code) pair()
    else { ask++; s.stage = 'code'; if (s.bind || s.vendor) s.msg = '' }
  }

  function back(at) {
    if (!editable()) return
    const r = backKey(s.boxes, at)
    ask++
    s.boxes = r.boxes; s.focus = r.focus; s.stage = 'code'; s.req = null; if (s.bind || s.vendor) s.msg = ''
  }

  return { state: s, show, hide, input, back, pair, join, next, prev, copy: copyPaste, paste: pasteCode, ageMin: () => requestAgeMin(s.req, now()), partners: createCloudChannels({ api, reactive }), add: createAddDevice({ api, reactive, copy, read, now, status, cloudAdd }) }
}
