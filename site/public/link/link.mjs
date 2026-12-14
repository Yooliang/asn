// 網頁核准頁的畫面程式。登入憑證只放在這個模組的變數（記憶體），不寫任何儲存空間；
// 登入往返（跳去 Google／GitHub 再回來）只暫存「驗證碼、state、短碼、名字」，回來讀完就清掉。
// 不寫 console。暴力防護由後台負責（每帳號輸錯 5 次鎖 15 分鐘），這裡只把後台的拒絕原樣告訴使用者，不自動重試。
import * as L from './logic.mjs'

const $ = id => document.getElementById(id)
const KEY = 'asn-link-stash'
let token = null
let busy = false
let request = null
let typed = false
let peeking = null
let shownCode = null
let unknownKind = false

const stashRead = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null') } catch { return null } }
const stashClear = () => { try { sessionStorage.removeItem(KEY) } catch {} }
const stashWrite = o => { try { sessionStorage.setItem(KEY, JSON.stringify(o)) } catch {} }

function say(text) { $('msg').textContent = text; $('msg').hidden = !text }
function show() {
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
  shownCode = shown?.forCode ?? null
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
  const url = L.buildAuthorizeUrl({ provider, state, challenge: await L.challengeOf(verifier) })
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
  peeking = peek()
  return peeking
}

async function peek() {
  request = null
  unknownKind = false
  const asked = L.normalizeUserCode($('code').value)
  const req = L.buildPeekRequest({ token, userCode: $('code').value })
  if (!req) return show()
  const reply = await post(req.url, req.init)
  if (L.normalizeUserCode($('code').value) !== asked) return
  const res = L.readPeekReply(reply.status, reply.body)
  if (res.ok && res.bind) history.replaceState(null, '', '/link/')
  if (L.needsTyping(res, typed)) {
    $('code').value = ''
    say(L.BIND_TEXT.retype)
  } else if (res.ok) {
    request = res
    request.forCode = asked
    if (res.cloud && res.name && !$('name').dataset.edited) $('name').value = res.name
  } else if (L.isLoginProblem(res.code)) {
    token = null
    say(res.text)
  } else if (res.code === 'invalid_code' || res.code === 'rate_limited' || res.code === 'unknown_kind') {
    unknownKind = res.code === 'unknown_kind'
    say(res.text)
  }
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
  const shownAtClick = shownCode
  if (peeking) await peeking
  if (unknownKind) return say(L.errorText('unknown_kind'))
  const codeNow = L.normalizeUserCode($('code').value)
  if ((shownAtClick !== null && shownAtClick !== codeAtClick) || codeNow !== codeAtClick || (request && request.forCode !== codeNow)) {
    await look()
    if (request) return say(L.errorText('code_changed'))
    if (!$('msg').textContent) say(L.errorText('code_unchecked'))
    return
  }
  if (request?.bind && !seenAtClick) {
    show()
    return say(L.BIND_TEXT.review)
  }
  const sent = request
  const req = L.buildApproveRequest({ token, userCode: $('code').value, name: $('name').value, nodeId: $('nodeid').value, bind: sent?.bind === true })
  if (req.error) return say(req.error)
  const reply = await post(req.url, req.init)
  const res = L.readApproveReply(reply.status, reply.body)
  if (res.ok) {
    token = null
    $('form').hidden = true
    $('warn').hidden = true
    $('done').textContent = L.doneText({ cloud: !!sent?.cloud, name: res.name, id: res.id, bind: sent?.bind === true })
    $('done').hidden = false
    history.replaceState(null, '', '/link/')
    return
  }
  if (L.isLoginProblem(res.code)) token = null
  say(res.text)
  show()
}

async function main() {
  const c = L.classifyReturn(location.search)
  if (c.kind === 'code') { $('code').value = c.userCode }
  else if (c.kind === 'oauth') await finishLogin(c.authCode, c.state)
  else if (c.kind === 'oauth_error') { stashClear(); history.replaceState(null, '', '/link/'); say('登入沒有完成，請再按一次登入') }
  show()
  await look()
  $('code').addEventListener('change', () => { say(''); look() })
  $('code').addEventListener('input', () => { typed = true })
  $('name').addEventListener('input', () => { $('name').dataset.edited = '1' })
  for (const b of document.querySelectorAll('[data-provider]')) b.addEventListener('click', () => startLogin(b.dataset.provider))
  $('form').addEventListener('submit', approve)
}
main()
