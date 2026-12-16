export const ALPHABET_RE = /^[A-HJ-NP-Z2-9]{8}$/
export const PEEK_KINDS = new Set(['cloud', 'host', 'bind'])
const hasControl = s => /[\u0000-\u001f\u007f-\u009f]/.test(s)

export function normalizeUserCode(v) {
  if (typeof v !== 'string') return null
  const raw = v.toUpperCase().replace(/[\s-]+/g, '')
  return ALPHABET_RE.test(raw) ? raw.slice(0, 4) + '-' + raw.slice(4) : null
}

export const STALE_CODE = /已經用過|已經過期/
export const UNKNOWN_KIND_TEXT = '這組碼無法辨認，請重新取得'
export const CODE_CHANGED_TEXT = '設備碼剛剛改過，已經重新確認，請看清楚說明後再按一次。'
export const CODE_UNREVIEWED_TEXT = '還沒看過這組設備碼的說明，已經幫你查好了，請看清楚說明後再按一次。'
export const CODE_RECHECKED_TEXT = '這組設備碼剛剛重新確認過，請看清楚說明後再按一次。'
export const CODE_UNCHECKED_TEXT = '設備碼剛剛改過，沒能重新確認，請檢查設備碼後再按一次。'
export const BIND_TEXT = Object.freeze({
  review: '請先看清楚上面的說明，確認沒問題再按一次「確認」。',
  confirm: '按下「確認」後，這台設備會被登記為你本人的設備。不是你剛剛在操作的那台，請不要確認。',
  replaces: '這台之前登記過另一把金鑰，核准後會換成這次的。',
  button: '確認',
})
export const HOST_CONFIRM_TEXT = '主機是新版時，核准後會一併登記為你本人的設備。'
export const CLAIM_PLATFORM = Object.freeze({ claude: 'Claude', codex: 'Codex', grok: 'Grok', muse: 'Muse' })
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
export const claimedLine = (peek, go = '核准', binds = false) => (peek?.claimed
  ? `代理自報的帳號是 ${CLAIM_PLATFORM[peek.claimed.vendor] ?? peek.claimed.vendor}「${peek.claimed.account}」。${CLAIMED_TEXT.note}${peek.accountState === 'existing' ? (binds ? CLAIMED_TEXT.existing(go) : CLAIMED_TEXT.existingUnbound(go)) : (binds ? CLAIMED_TEXT.fresh(go) : CLAIMED_TEXT.freshUnbound(go))}`
  : '')
export const NEED_CODE_TEXT = '請輸入主機上顯示的 8 碼設備碼（例如 ABCD-2345）'
export const NEED_NAME_TEXT = '請輸入這台主機的名字（1 到 40 個字）'

const recheckText = (seen, code, bind) => (seen !== null && seen !== code ? CODE_CHANGED_TEXT : bind ? BIND_TEXT.review : seen === code ? CODE_RECHECKED_TEXT : CODE_UNREVIEWED_TEXT)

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
    return { ok: true, cloud: kind === 'cloud', name, minutes, ...bind, ...(kind === 'cloud' ? claimedOf(body) : {}) }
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

export const approveFields = () => ({ approveForm: false, code: '', hostName: '', hostId: '', approved: '', req: null, unknown: false, checking: false, bindMode: false, reqText: '', confirmText: '', replaceText: '', approveLabel: '' })

export function createHostApprove({ s, api, errText, cleanName, now = () => Date.now() }) {
  let peeking = null
  let shownCode = null
  let seenCode = null
  let pressed = null
  let filled = null
  const failed = new Map()
  const pending = new Map()
  const codeOf = () => normalizeUserCode(s.code)

  function show() {
    const r = s.req
    s.bindMode = r?.bind === true
    s.reqText = describeRequest(r, now())
    s.confirmText = confirmLine(r)
    s.replaceText = replaceWarning(r)
    s.approveLabel = approveLabel(r)
    shownCode = r?.forCode ?? null
    if (shownCode !== null) seenCode = shownCode
  }

  function clear() {
    seenCode = null
    s.req = null; s.unknown = false; s.checking = false
    show()
  }

  function ask(code) {
    let p = pending.get(code)
    if (!p) {
      p = (async () => api.peek(code))().finally(() => pending.delete(code))
      pending.set(code, p)
    }
    return p
  }

  function outdated(asked) {
    if (codeOf() === asked) return false
    if (!pending.has(codeOf())) { s.checking = false; show() }
    return true
  }

  async function peek() {
    s.req = null; s.unknown = false; shownCode = null
    const asked = codeOf()
    if (!asked) { s.checking = false; return show() }
    if (failed.has(asked)) {
      s.checking = false
      s.msg = failed.get(asked)
      return show()
    }
    s.checking = true
    let body
    try {
      body = await ask(asked)
    } catch (e) {
      if (outdated(asked)) return
      s.checking = false
      const text = errText(e)
      if (STALE_CODE.test(text)) failed.set(asked, text)
      s.msg = text
      return show()
    }
    if (outdated(asked)) return
    s.checking = false
    const res = readPeekBody(body)
    if (res.ok) {
      s.req = { ...res, forCode: asked }
      if (res.cloud && res.name && !String(s.hostName).trim()) { s.hostName = res.name; filled = res.name }
      if (pressed && pressed.shown !== asked) s.msg = recheckText(pressed.seen, asked, res.bind === true)
    } else {
      s.unknown = true
      s.msg = res.text
    }
    show()
  }

  function look() {
    if (filled !== null && s.hostName === filled) s.hostName = ''
    filled = null
    peeking = peek()
    return peeking
  }

  const onChange = () => { s.msg = ''; return look() }
  const snapshot = () => ({ code: codeOf(), shown: shownCode, seen: shownCode ?? seenCode })
  const press = () => { pressed = snapshot() }
  const unpress = e => { if (e?.type === 'pointercancel') pressed = null }
  const open = () => { s.msg = ''; s.approved = ''; pressed = null; clear(); s.approveForm = true }
  const cancel = () => { clear(); s.approveForm = false }
  const reset = () => { clear(); Object.assign(s, { approveForm: false, code: '', hostName: '', hostId: '', approved: '' }) }

  async function submit({ code: codeAtClick, shown: shownAtClick, seen: seenAtClick }) {
    s.msg = ''
    if (peeking) await peeking
    if (s.unknown) { s.msg = UNKNOWN_KIND_TEXT; return }
    const codeNow = codeOf()
    if (!codeNow) { s.msg = NEED_CODE_TEXT; return }
    if (shownAtClick !== codeAtClick || codeNow !== codeAtClick || !s.req || s.req.forCode !== codeNow) {
      if (!(s.req && s.req.forCode === codeNow && codeNow === codeAtClick)) await look()
      if (s.req) { s.msg = recheckText(seenAtClick, codeNow, s.req.bind === true); return }
      if (!s.msg) s.msg = CODE_UNCHECKED_TEXT
      return
    }
    const sent = s.req
    const bind = sent.bind === true
    const name = bind ? '' : cleanName(s.hostName)
    if (!bind && !name) { s.msg = NEED_NAME_TEXT; return }
    const nodeId = bind ? '' : String(s.hostId).trim()
    try {
      const r = await api.approve(codeNow, name, nodeId, bind)
      const done = doneText({ cloud: sent.cloud, bind, name: r?.name || name || sent.name || '', id: r?.id || '' })
      reset()
      s.approved = done
    } catch (e) {
      s.msg = errText(e)
      show()
    }
  }

  async function approve(e) {
    if (e?.type === 'keydown') pressed = null
    const snap = pressed ?? snapshot()
    pressed = null
    if (s.busy) return
    s.busy = true
    try { await submit(snap) } finally { s.busy = false }
  }

  return { look: onChange, approve, press, unpress, open, cancel, reset }
}
