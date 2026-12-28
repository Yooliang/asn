export const ALPHABET_RE = /^[A-HJ-NP-Z2-9]{8}$/
export const PEEK_KINDS = new Set(['cloud', 'host', 'bind'])
const hasControl = s => /[\u0000-\u001f\u007f-\u009f]/.test(s)

export const STALE_CODE = /已經用過|已經過期/
export const UNKNOWN_KIND_TEXT = '這組碼無法辨認，請重新取得'
export const BIND_TEXT = Object.freeze({
  review: '請先看清楚上面的說明，確認沒問題再按一次「確認」。',
  confirm: '按下「確認」後，這台設備會被登記為你本人的設備。不是你剛剛在操作的那台，請不要確認。',
  replaces: '這台之前登記過另一把金鑰，核准後會換成這次的。',
  button: '確認',
})
export const HOST_CONFIRM_TEXT = '主機是新版時，核准後會一併登記為你本人的設備。'
export const CLAIM_PLATFORM = Object.freeze({ claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', muse: 'Muse' })
export const CLAIMED_TEXT = Object.freeze({
  note: '廠牌與信箱是代理自己填的，未經驗證，請核對是不是你的帳號。',
  existing: go => `這個帳號已經在帳號頁上了；按${go}會再綁一個雲端對話到它。`,
  fresh: go => `帳號頁上還沒有這個帳號；按${go}綁定後，代理回報時會長出卡片。`,
  existingUnbound: go => `這個帳號已經在帳號頁上了；按${go}只會加入、不會綁帳號，要綁請在帳號頁配對。`,
  freshUnbound: go => `帳號頁上還沒有這個帳號；按${go}只會加入、不會綁帳號，要綁請在帳號頁配對。`,
  mismatch: '代理自報的帳號和要綁的不一樣，沒有加入。請核對後重新申請。',
  none: go => `這個代理沒有自報帳號，按${go}只會加入、不會綁帳號，帳號頁可能不會出現新卡片。`,
})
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
export const joinedOf = body => {
  const { id, name, account } = body?.joined ?? {}
  return typeof id === 'string' && id ? { joined: { id, name: typeof name === 'string' ? name : '', account: cleanClaimed(account) } } : {}
}
export const claimedLine = (peek, go = '核准', binds = false) => (peek?.claimed
  ? `代理自報的帳號是 ${CLAIM_PLATFORM[peek.claimed.vendor] ?? peek.claimed.vendor}「${peek.claimed.account}」。${CLAIMED_TEXT.note}${peek.accountState === 'existing' ? (binds ? CLAIMED_TEXT.existing(go) : CLAIMED_TEXT.existingUnbound(go)) : (binds ? CLAIMED_TEXT.fresh(go) : CLAIMED_TEXT.freshUnbound(go))}`
  : '')
export const NEED_NAME_TEXT = '請輸入這台主機的名字（1 到 40 個字）'

const RAW_KIND = /^[a-z_]{1,20}$/

export function logUnknownKind(body) {
  const v = body?.kind === 'unknown' ? body.raw : body?.kind
  console.info('[ASN] 設備碼預覽認不出類型', typeof v === 'string' && RAW_KIND.test(v) ? v : 'other')
}

export function readPeekBody(body) {
  const kind = body?.kind
  if (body && PEEK_KINDS.has(kind)) {
    const name = typeof body.name === 'string' && body.name.trim() && !hasControl(body.name) ? [...body.name.trim()].slice(0, 40).join('') : null
    const minutes = Number.isFinite(body.age_s) && body.age_s >= 0 ? Math.floor(body.age_s / 60) : null
    const bind = kind === 'bind' ? { bind: true, replacesKey: body.replaces_key === true } : {}
    return { ok: true, cloud: kind === 'cloud', name, minutes, ...bind, ...(kind === 'cloud' ? claimedOf(body) : {}), ...joinedOf(body) }
  }
  logUnknownKind(body)
  return { ok: false, code: 'unknown_kind', text: UNKNOWN_KIND_TEXT }
}

const clock = t => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`

export function describeRequest(peek, now = Date.now(), go = '核准', binds = false) {
  if (!peek?.ok) return ''
  if (peek.bind) {
    const node = peek.name ? `你的設備「${peek.name}」` : '你的一台設備'
    const at = peek.minutes === null ? '' : peek.minutes < 1 ? '，不到 1 分鐘前出現' : `，${peek.minutes} 分鐘前（約 ${clock(new Date(now - peek.minutes * 60000))}）出現`
    return `這組綁定短碼來自${node}${at}。確認那是你剛剛在操作的那台。`
  }
  const when = peek.minutes === null ? '' : peek.minutes < 1 ? '，不到 1 分鐘前提出' : `，${peek.minutes} 分鐘前提出`
  const who = peek.cloud ? (peek.name ? `雲端代理「${peek.name}」` : '一個雲端代理') : '一台無畫面主機'
  const check = peek.cloud ? `只有在你剛請自己的代理申請、設備碼也和代理在對話裡給你的一樣時，才按${go}。` : `確認設備碼和主機畫面上顯示的一樣，再按${go}。`
  const claimed = claimedLine(peek, go, binds)
  return `申請加入的是${who}${when}。${claimed ? claimed + ' ' : ''}${check}`
}

export const confirmLine = peek => (peek?.ok && !peek.cloud ? (peek.bind ? BIND_TEXT.confirm : HOST_CONFIRM_TEXT) : '')
export const replaceWarning = peek => (peek?.ok && peek.bind && peek.replacesKey ? BIND_TEXT.replaces : '')
export const approveLabel = peek => (peek?.ok && peek.bind ? BIND_TEXT.button : '')

export function doneText({ cloud, bind, name, id, list = '雲端代理清單' }) {
  if (bind) return `已確認「${name}」（節點代號 ${id}）是你本人的設備。回到那台設備，幾秒內會自動完成。`
  if (cloud) return `已讓雲端代理「${name}」加入（節點代號 ${id}）。代理幾秒內會自己完成設定，之後會出現在${list}裡。`
  return `已核准「${name}」（${id}），主機會自動拿到金鑰，不用再貼任何東西。`
}
