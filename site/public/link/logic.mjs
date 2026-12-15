import { AUTH_BASE, RELAY_URL, SITE_ORIGIN, SITE_ORIGINS, ANON_KEY } from './config.mjs'

const ALPHABET_RE = /^[A-HJ-NP-Z2-9]{8}$/
const NODE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/
const PROVIDERS = ['google', 'github']

// 短碼正規化（同後台 normalizeUserCode）：不分大小寫，容忍空白與連字號；不合格回 null
export function normalizeUserCode(v) {
  if (typeof v !== 'string') return null
  const raw = v.toUpperCase().replace(/[\s-]+/g, '')
  return ALPHABET_RE.test(raw) ? raw.slice(0, 4) + '-' + raw.slice(4) : null
}

export function parseUserCode(search) {
  return normalizeUserCode(new URLSearchParams(search).get('code') ?? '')
}

// 網址分類：短碼進站、登入完成回來（授權碼＋state）、供應商回報失敗、什麼都沒有
export function classifyReturn(search) {
  const q = new URLSearchParams(search)
  const code = q.get('code') ?? ''
  const state = q.get('state') ?? ''
  if (q.get('error') && state) return { kind: 'oauth_error' }
  const uc = normalizeUserCode(code)
  if (uc) return { kind: 'code', userCode: uc }
  if (code && state) return { kind: 'oauth', authCode: code, state }
  return { kind: 'none' }
}

const TEXTS = {
  invalid_code: '設備碼不對、已經用過，或已經過期（10 分鐘內有效）。打錯了就改正再試；過期或用過的設備碼不能再用，請主機重新登入或請雲端代理重新給一組',
  rate_limited: '輸錯太多次了，這個帳號請 15 分鐘後再試',
  id_taken: '這個節點代號已經有人用了，請換一個',
  bad_id_prefix: '節點代號的開頭不符合這個帳號的規則，請留空讓系統自動取，或改用帳號指定的開頭',
  too_many: '節點（電腦、雲端代理、無畫面主機）已達上限，請先到 ASN 撤銷用不到的',
  tenant_inactive: '這個帳號目前停用中',
  unauthorized: '還沒登入或登入已失效，請重新登入',
  bad_request: '送出的內容不合格，請檢查設備碼與名字',
  internal: '伺服器暫時有問題，請稍後再試',
  network: '連不上伺服器，請檢查網路後再試',
  unknown_kind: '這組碼無法辨認，請重新取得',
  code_changed: '設備碼剛剛改過，已經重新確認，請看清楚說明後再按一次。',
  code_unreviewed: '還沒看過這組設備碼的說明，已經幫你查好了，請看清楚說明後再按一次。',
  code_rechecked: '這組設備碼剛剛重新確認過，請看清楚說明後再按一次。',
  code_unchecked: '設備碼剛剛改過，沒能重新確認，請檢查設備碼後再按一次。',
  account_mismatch: '代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。',
}
export const BIND_TEXT = {
  retype: '這是一組綁定短碼。為了確認是你本人在操作，請不要從連結帶入，改在上面的欄位自己輸入那台設備上顯示的 8 碼。',
  review: '請先看清楚上面的說明，確認沒問題再按一次「確認」。',
  confirm: '按下「確認」後，這台設備會被登記為你本人的設備。不是你剛剛在操作的那台，請不要確認。',
  replaces: '這台之前登記過另一把金鑰，核准後會換成這次的。',
  button: '確認',
}
const HOST_CONFIRM = '主機是新版時，核准後會一併登記為你本人的設備。'
export const recheckText = (seen, code, bind) => (seen !== null && seen !== code ? errorText('code_changed') : bind ? BIND_TEXT.review : errorText(seen === code ? 'code_rechecked' : 'code_unreviewed'))
export function errorText(code) {
  return TEXTS[code] ?? '沒有成功，請稍後再試'
}
export const isLoginProblem = code => code === 'unauthorized'

export function buildPeekRequest({ token, userCode }) {
  const uc = normalizeUserCode(userCode)
  if (!token || !uc) return null
  return {
    url: `${RELAY_URL}?action=device_code_peek`,
    init: { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ user_code: uc }) },
  }
}

export const CLAIM_PLATFORM = { claude: 'Claude', codex: 'Codex', grok: 'Grok', muse: 'Muse' }
export const CLAIMED_TEXT = {
  note: '廠牌與信箱是代理自己填的，未經驗證，請核對是不是你的帳號。',
  existing: go => `這個帳號已經在帳號頁上了；按${go}會再綁一個雲端對話到它。`,
  fresh: go => `帳號頁上還沒有這個帳號；按${go}綁定後，代理回報時會長出卡片。`,
  mismatch: '代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。',
  none: go => `這個代理沒有自報帳號，按${go}只會加入、不會綁帳號，帳號頁可能不會出現新卡片。`,
}
export function cleanClaimed(v) {
  const vendor = typeof v?.vendor === 'string' ? v.vendor.trim().toLowerCase() : ''
  const account = typeof v?.email === 'string' ? v.email.trim().toLowerCase() : typeof v?.account === 'string' ? v.account.trim().toLowerCase() : ''
  const ok = /^[a-z]{2,20}$/.test(vendor) && account.length >= 3 && account.length <= 120 && account.split('@').length === 2 && !account.startsWith('@') && !account.endsWith('@') && !/[\s\u0000-\u001f\u007f-\u009f]/.test(account)
  return ok ? { vendor, account } : null
}
export const claimedOf = body => {
  const claimed = cleanClaimed(body?.claimed)
  return claimed ? { claimed, accountState: body?.account_state === 'existing' ? 'existing' : 'new' } : {}
}
export const claimedLine = (peek, go = '核准') => (peek?.claimed
  ? `代理自報的帳號是 ${CLAIM_PLATFORM[peek.claimed.vendor] ?? peek.claimed.vendor}「${peek.claimed.account}」。${CLAIMED_TEXT.note}${peek.accountState === 'existing' ? CLAIMED_TEXT.existing(go) : CLAIMED_TEXT.fresh(go)}`
  : '')

export function readPeekReply(status, body) {
  const kind = body?.kind
  if (status === 200 && body && (kind === 'cloud' || kind === 'host' || kind === 'bind')) {
    const name = typeof body.name === 'string' && body.name.trim() && !hasControl(body.name) ? [...body.name.trim()].slice(0, 40).join('') : null
    const minutes = Number.isFinite(body.age_s) && body.age_s >= 0 ? Math.floor(body.age_s / 60) : null
    const bind = kind === 'bind' ? { bind: true, replacesKey: body.replaces_key === true } : {}
    return { ok: true, cloud: kind === 'cloud', name, minutes, ...bind, ...(kind === 'cloud' ? claimedOf(body) : {}) }
  }
  const code = typeof body?.error === 'string' ? body.error : status === 200 ? 'unknown_kind' : status === 401 ? 'unauthorized' : status === 0 ? 'network' : status >= 500 ? 'internal' : ''
  return { ok: false, code, text: errorText(code) }
}

const clock = t => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`

export function describeRequest(peek, now = Date.now()) {
  if (!peek?.ok) return ''
  if (peek.bind) {
    const node = peek.name ? `你的設備「${peek.name}」` : '你的一台設備'
    const at = peek.minutes === null ? '' : peek.minutes < 1 ? '，不到 1 分鐘前出現' : `，${peek.minutes} 分鐘前（約 ${clock(new Date(now - peek.minutes * 60000))}）出現`
    return `這組綁定短碼來自${node}${at}。確認那是你剛剛在操作的那台。`
  }
  const when = peek.minutes === null ? '' : peek.minutes < 1 ? '，不到 1 分鐘前提出' : `，${peek.minutes} 分鐘前提出`
  const who = peek.cloud ? (peek.name ? `雲端代理「${peek.name}」` : '一個雲端代理') : '一台無畫面主機'
  const check = peek.cloud ? '只有在你剛請自己的代理申請、設備碼也和代理在對話裡給你的一樣時，才按核准。' : '確認設備碼和主機畫面上顯示的一樣，再按核准。'
  const claimed = claimedLine(peek)
  return `申請加入的是${who}${when}。${claimed ? claimed + ' ' : ''}${check}`
}

export const confirmText = peek => (peek?.ok && !peek.cloud ? (peek.bind ? BIND_TEXT.confirm : HOST_CONFIRM) : '')
export const replaceWarning = peek => (peek?.ok && peek.bind && peek.replacesKey ? BIND_TEXT.replaces : '')
export const approveLabel = peek => (peek?.ok && peek.bind ? BIND_TEXT.button : '核准')
export const needsTyping = (peek, typed) => !!(peek?.ok && peek.bind && !typed)

export function doneText({ cloud, name, id, bind, account }) {
  const shown = name || id
  if (bind) return `已確認「${shown}」（節點代號 ${id}）是你本人的設備。回到那台設備，幾秒內會自動完成；這個頁面可以關掉了。`
  const claimed = cleanClaimed(account)
  return cloud
    ? `已讓雲端代理「${shown}」加入（節點代號 ${id}）${claimed ? `，並綁到 ${CLAIM_PLATFORM[claimed.vendor] ?? claimed.vendor} 帳號「${claimed.account}」` : ''}。代理幾秒內會自己完成設定，之後會出現在你的雲端代理清單；這個頁面可以關掉了。`
    : `已核准「${shown}」（節點代號 ${id}）。回到主機畫面，幾秒內會自動完成；這個頁面可以關掉了。`
}

const hasControl = s => /[\u0000-\u001f\u007f-\u009f]/.test(s)

export function buildApproveRequest({ token, userCode, name, nodeId, bind, account }) {
  if (!token) return { error: '請先登入' }
  const uc = normalizeUserCode(userCode)
  if (!uc) return { error: '請輸入主機上顯示的 8 碼設備碼（例如 ABCD-2345）' }
  if (bind === true) {
    return {
      url: `${RELAY_URL}?action=device_code_approve`,
      init: { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ user_code: uc, bind: true }) },
    }
  }
  const nm = String(name ?? '').trim()
  const n = [...nm].length
  if (n < 1 || n > 40 || hasControl(nm)) return { error: '請輸入這台主機的名字（1 到 40 個字）' }
  const id = String(nodeId ?? '').trim()
  if (id && !NODE_ID_RE.test(id)) return { error: '節點代號只能用英文、數字、-、_，最多 32 個字' }
  const body = { user_code: uc, name: nm }
  const claimed = cleanClaimed(account)
  if (claimed) body.account = { vendor: claimed.vendor, email: claimed.account }
  if (id) body.node_id = id
  return {
    url: `${RELAY_URL}?action=device_code_approve`,
    init: { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) },
  }
}

export function readApproveReply(status, body) {
  if (status === 0) return { ok: false, code: 'network', text: errorText('network') }
  if (status === 200 && body && typeof body.id === 'string' && body.id) return { ok: true, id: body.id, name: typeof body.name === 'string' ? body.name : '' }
  const code = typeof body?.error === 'string' ? body.error : status === 401 ? 'unauthorized' : status >= 500 ? 'internal' : status === 200 ? 'internal' : ''
  return { ok: false, code, text: errorText(code) }
}

// ---------- 登入（Supabase OAuth，PKCE） ----------

const b64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const rand = n => b64u(crypto.getRandomValues(new Uint8Array(n)))
export const newVerifier = () => rand(32)
export const newState = () => rand(16)
export async function challengeOf(verifier) {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}

export const redirectTo = (state, origin = SITE_ORIGIN) => `${SITE_ORIGINS.includes(origin) ? origin : SITE_ORIGIN}/link/?state=${state}`

export function buildAuthorizeUrl({ provider, state, challenge, origin }) {
  if (!PROVIDERS.includes(provider)) return null
  return `${AUTH_BASE}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(redirectTo(state, origin))}&code_challenge=${challenge}&code_challenge_method=s256`
}

export function buildTokenRequest({ authCode, verifier }) {
  return {
    url: `${AUTH_BASE}/auth/v1/token?grant_type=pkce`,
    init: { method: 'POST', headers: { apikey: ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ auth_code: authCode, code_verifier: verifier }) },
  }
}

export function tokenFromReply(status, body) {
  const t = body?.access_token
  return status === 200 && typeof t === 'string' && t ? t : null
}

// 常數時間比較
function same(a, b) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

// 登入回來：暫存的驗證碼與 state 都要在，且 state 相符
export function checkReturn(stash, state) {
  if (!stash || !stash.v || !stash.s || !state) return { ok: false }
  return same(String(stash.s), String(state)) ? { ok: true } : { ok: false }
}
