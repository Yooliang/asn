import * as L from './logic.mjs'

const $ = id => document.getElementById(id)
const KEY = 'asn-link-stash'
let token = null
let busy = false
let request = null
let typed = false
let peeking = null
let shownCode = null
let seenCode = null
const recent = new Map()
let pressed = null
let filledName = null
const failed = new Map()
const inflight = new Map()
let unknownKind = false
let checking = false
let finished = false

const stashRead = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null') } catch { return null } }
const stashClear = () => { try { sessionStorage.removeItem(KEY) } catch {} }
const stashWrite = o => { try { sessionStorage.setItem(KEY, JSON.stringify(o)) } catch {} }

function say(text) { $('msg').textContent = text; $('msg').hidden = !text }
function hold(on) {
  checking = on
  $('approve-box').classList.toggle('checking', on)
}
function show() {
  if (finished || checking) return
  $('login-box').hidden = !!token
  $('approve-box').hidden = !token
  const shown = token ? request : null
  $('who').textContent = !token ? '' : shown?.bind ? '已登入。請看清楚下面的說明：' : '已登入。確認設備碼沒錯後，按「核准」：'
  const fill = (id, text) => { $(id).textContent = text; $(id).hidden = !text }
  fill('request', L.describeRequest(shown))
  fill('confirm', L.confirmText(shown))
  fill('replace-warn', L.replaceWarning(shown))
  $('approve').textContent = L.approveLabel(shown)
  $('approve').hidden = unknownKind
  $('fields').hidden = !!shown?.bind
  $('warn').hidden = !!shown?.bind
  shownCode = shown?.forCode ?? null
  if (shownCode !== null) seenCode = shownCode
  if (shown?.bind) shown.seen = true
}
function lock(on) { busy = on; for (const b of document.querySelectorAll('button')) b.disabled = on }

async function post(url, init) {
  try {
    const r = await fetch(url, { ...init, cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit' })
    return { status: r.status, body: await r.json().catch(() => null) }
  } catch { return { status: 0, body: null } }
}

async function startLogin(provider) {
  if (busy) return
  const userCode = L.normalizeUserCode($('code').value)
  const verifier = L.newVerifier(), state = L.newState()
  const url = L.buildAuthorizeUrl({ provider, state, challenge: await L.challengeOf(verifier), origin: location.origin })
  if (!url) return say('不支援這種登入方式')
  stashWrite({ v: verifier, s: state, c: userCode ?? '', n: $('name').value, i: $('nodeid').value, t: typed })
  location.assign(url)
}

async function finishLogin(authCode, state) {
  const stash = stashRead()
  stashClear()
  history.replaceState(null, '', '/link/' + (stash?.c ? '?code=' + stash.c : ''))
  typed = stash?.t === true
  if (stash) { $('code').value = stash.c || ''; $('name').value = stash.n || $('name').value; $('nodeid').value = stash.i || '' }
  if (!L.checkReturn(stash, state).ok) return say('登入沒有完成（這次登入的資料對不上），請再按一次登入')
  const r = L.buildTokenRequest({ authCode, verifier: stash.v })
  const { status, body } = await post(r.url, r.init)
  token = L.tokenFromReply(status, body)
  if (!token) say(status === 0 ? L.errorText('network') : '登入沒有成功，請再試一次')
}

function look() {
  if (filledName !== null && !$('name').dataset.edited) $('name').value = $('name').defaultValue
  filledName = null
  const code = L.normalizeUserCode($('code').value)
  if (code && inflight.has(code)) return (peeking = inflight.get(code))
  const p = peek().finally(() => { if (inflight.get(code) === p) inflight.delete(code) })
  if (code) inflight.set(code, p)
  peeking = p
  return p
}

function putBack(now) {
  if (!now || request?.forCode === now || !recent.has(now)) return false
  request = recent.get(now)
  if (filledName !== null && !$('name').dataset.edited) $('name').value = $('name').defaultValue
  filledName = null
  if (request.cloud && request.name && !$('name').dataset.edited) { $('name').value = request.name; filledName = request.name }
  return true
}

async function peek() {
  request = null
  unknownKind = false
  shownCode = null
  const asked = L.normalizeUserCode($('code').value)
  const cached = !!asked && failed.has(asked)
  const req = cached ? null : L.buildPeekRequest({ token, userCode: $('code').value })
  if (!req) {
    hold(false)
    if (cached) say(failed.get(asked))
    if (pressed?.over) pressed = null
    return show()
  }
  hold(true)
  const reply = await post(req.url, req.init)
  if (finished) return
  const now = L.normalizeUserCode($('code').value)
  if (now !== asked) {
    const late = L.readPeekReply(reply.status, reply.body)
    if (late.ok && !late.bind) recent.set(asked, { ...late, forCode: asked })
    else if (!late.ok) recent.clear()
    if (inflight.has(now)) return
    if (request?.forCode !== now) request = null
    putBack(now)
    hold(false)
    if (pressed?.over) pressed = null
    return show()
  }
  hold(false)
  const res = L.readPeekReply(reply.status, reply.body)
  if (res.ok && res.bind) history.replaceState(null, '', '/link/')
  if (L.needsTyping(res, typed)) {
    $('code').value = ''
    say(L.BIND_TEXT.retype)
  } else if (res.ok) {
    request = res
    request.forCode = asked
    recent.set(asked, request)
    if (res.cloud && res.name && !$('name').dataset.edited) { $('name').value = res.name; filledName = res.name }
    if (pressed && pressed.shown !== asked) say(L.recheckText(pressed.seen, asked, res.bind === true))
  } else if (L.isLoginProblem(res.code)) {
    token = null
    recent.clear()
    say(res.text)
  } else if (res.code === 'invalid_code' || res.code === 'rate_limited' || res.code === 'unknown_kind') {
    unknownKind = res.code === 'unknown_kind'
    recent.clear()
    if (res.code === 'invalid_code') failed.set(asked, res.text)
    say(res.text)
  } else {
    recent.clear()
  }
  if (pressed?.over) pressed = null
  show()
}

async function approve(ev) {
  ev.preventDefault()
  if (busy) return
  lock(true)
  try { await submit() } finally { lock(false) }
}

async function submit() {
  say('')
  const seenAtClick = !!request?.seen
  const codeAtClick = L.normalizeUserCode($('code').value)
  const shownAtClick = pressed ? pressed.shown : shownCode
  const seenAtClickCode = pressed ? pressed.seen : (shownCode ?? seenCode)
  pressed = null
  if (peeking) await peeking
  if (unknownKind) return say(L.errorText('unknown_kind'))
  const codeNow = L.normalizeUserCode($('code').value)
  if (codeNow && failed.has(codeNow)) return say(failed.get(codeNow))
  if (shownAtClick !== codeNow || codeNow !== codeAtClick || (codeNow && request?.forCode !== codeNow)) {
    if (!(request && request.forCode === codeNow)) await look()
    if (request) return say(L.recheckText(seenAtClickCode, codeNow, request.bind === true))
    if (!$('msg').textContent) say(L.errorText('code_unchecked'))
    return
  }
  if (request?.bind && !seenAtClick) {
    show()
    return say(L.BIND_TEXT.review)
  }
  const sent = request
  const req = L.buildApproveRequest({ token, userCode: $('code').value, name: $('name').value, nodeId: $('nodeid').value, bind: sent?.bind === true, account: sent?.claimed ?? null })
  if (req.error) return say(req.error)
  const reply = await post(req.url, req.init)
  const res = L.readApproveReply(reply.status, reply.body)
  if (res.ok) {
    finished = true
    token = null
    $('form').hidden = true
    $('warn').hidden = true
    $('done').textContent = L.doneText({ cloud: !!sent?.cloud, name: res.name, id: res.id, bind: sent?.bind === true, account: sent?.claimed ?? null })
    $('done').hidden = false
    history.replaceState(null, '', '/link/')
    return
  }
  if (L.isLoginProblem(res.code)) token = null
  say(res.text)
  show()
}

const onButton = ev => !!ev && $('approve').contains(ev.target)

function release() {
  if (!pressed) return
  if (checking) pressed.over = true
  else pressed = null
}

async function main() {
  const c = L.classifyReturn(location.search)
  if (c.kind === 'code') { $('code').value = c.userCode }
  else if (c.kind === 'oauth') await finishLogin(c.authCode, c.state)
  else if (c.kind === 'oauth_error') { stashClear(); history.replaceState(null, '', '/link/'); say('登入沒有完成，請再按一次登入') }
  show()
  await look()
  $('code').addEventListener('change', () => { say(''); look() })
  $('code').addEventListener('input', () => {
    typed = true
    if (token && !checking && putBack(L.normalizeUserCode($('code').value))) { say(''); show() }
  })
  $('name').addEventListener('input', () => { $('name').dataset.edited = '1' })
  for (const b of document.querySelectorAll('[data-provider]')) b.addEventListener('click', () => startLogin(b.dataset.provider))
  $('approve').addEventListener('pointerdown', () => { pressed = { shown: shownCode, seen: shownCode ?? seenCode } })
  $('approve').addEventListener('pointercancel', release)
  $('approve').addEventListener('contextmenu', release)
  document.addEventListener('pointerup', ev => { if (!onButton(ev)) release() })
  document.addEventListener('pointerdown', ev => { if (!onButton(ev)) pressed = null })
  $('form').addEventListener('keydown', ev => { if (ev?.key === 'Enter' || ev?.key === ' ') pressed = null })
  $('form').addEventListener('submit', approve)
}
main()
