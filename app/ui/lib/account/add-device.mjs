import { RELAY_URL } from '../../vendor/relay-url.mjs'
import { ADD_BUTTON_TEXT, ADD_KIND_TITLE } from './account-roster.mjs'
import { copyText, readClipboard } from '../rooms/groups.mjs'
import { authApi, linkApi } from '../core/tauri.mjs'
import { latestCall } from '../core/latest-call.mjs'
import { CLOUD_SKILL_URL, cleanName, cloudErrorText, DEFAULT_NAME, joined, KEY_ENV, networkKeyNote, rowsFromList } from './cloud-invite.mjs'
import { CLAIM_TEXT, backKey, claimCodeOf, claimMismatch, cleanBind, cleanVendor, emptyBoxes, hasClaimCode, joinedElsewhere, putChars, sameAccount } from './cloud-claim.mjs'
import { NEED_NAME_TEXT, STALE_CODE, UNKNOWN_KIND_TEXT, approveLabel, confirmLine, describeRequest, doneText, readPeekBody, replaceWarning } from './host-approve.mjs'

export const DOWNLOAD_URL = 'https://www.myasn.app'
export const INSTALL_COMMAND = 'curl -fsSL https://www.myasn.app/install.sh | sh'
export const PASSWORD_PASTE = `請閱讀並照著做：${CLOUD_SKILL_URL}\nASN 後端網址：${RELAY_URL}\n連線密碼我會設在環境變數 ${KEY_ENV}，或存成平台的網路密鑰、由平台代帶（文件第 1.2 節）。不要印出或寫進任何檔案。`
export const CLIP_CLEAR_MS = 60_000

const SAFETY = '設備碼 10 分鐘內有效、只能用一次。只輸入你剛剛自己申請拿到的設備碼，別人傳給你的不要輸入。'

export const ADD_TEXT = Object.freeze({
  buttons: Object.freeze({ ...ADD_BUTTON_TEXT, host: '＋雲端設備' }),
  back: '← 設備',
  backAccounts: '← 帳號',
  titles: Object.freeze({ pc: ADD_KIND_TITLE.pc, agent: ADD_KIND_TITLE.agent, host: '雲端設備', code: '輸入設備碼', joined: '輸入設備碼' }),
  pcLead: '在那台電腦或手機安裝 ASN，用同一個帳號登入，它就會出現在設備清單。',
  pcSupport: '支援 Windows、Linux、Android。',
  urlLabel: '下載網址',
  download: '開啟下載頁',
  downloadFail: '開不了下載頁，請自己在瀏覽器輸入上面的網址',
  done: '完成',
  cancel: '取消',
  next: '下一步',
  prev: '上一步',
  paste: '貼上',
  ways: Object.freeze({ code: '設備碼', password: '手動密碼' }),
  you: '你做',
  agentDoes: '代理做',
  hostDoes: '主機做',
  talk: '把說明貼給代理',
  copyTalk: '複製說明',
  copiedTalk: '已複製',
  agentAsks: '代理申請，給你 8 碼',
  enterCode: '輸入 8 碼、按完成',
  agentOnline: '代理上線、報自己的名字',
  runCommand: '在那台 Linux 主機貼這一行',
  copyCommand: '複製指令',
  hostInstalls: '自動安裝，印出 8 碼',
  hostRuns: '自動啟動，開機也會自己跑',
  makePassword: '建立密碼，設到代理的平台',
  make: '建立密碼',
  setPassword: '把連線密碼設到代理的平台',
  password: '連線密碼',
  show: '顯示',
  hide: '隱藏',
  copyPassword: '複製密碼',
  copiedPassword: '已複製密碼',
  get onceNote() { return `只會顯示這一次。貼到平台的「秘密環境變數」，名稱 ${KEY_ENV}，不要貼進聊天。${networkKeyNote()}` },
  clipNote: '複製密碼後 60 秒會嘗試自動清掉剪貼簿（不保證清得掉）：貼完請回到這裡，才清得掉；清掉的是剪貼簿裡當時的內容，中間複製了別的也會被清。',
  clipCleared: '已清掉剪貼簿。',
  clipFail: '沒能清掉剪貼簿，密碼可能還在裡面。請複製別的內容蓋掉。',
  doneSecret: '完成（關掉後看不到密碼）',
  joined: name => `「${name}」已加入。`,
  codeLead: Object.freeze({ agent: '輸入對方給你的 8 碼設備碼，可以整組直接貼上。', host: '輸入主機印出的 8 碼設備碼，可以整組直接貼上。' }),
  safety: SAFETY,
  nameLabel: '名字',
  nameNote: '名字是對方自己填的，不代表它的身分。',
  accountLabel: '掛到帳號（可不選）',
  noAccount: '不掛帳號',
  idLabel: '節點代號（可留空，系統自動取）',
  pairTo: '配對到帳號：',
  againNote: '這個帳號已經有雲端了。只是要替同一個雲端代理加夥伴，請回上一頁按「加入夥伴」。真的要再配一個時注意：把下面的說明或密碼貼到已經有 ASN 設定的環境，會蓋掉舊設定，舊夥伴可能就連不上。',
  checking: '正在確認設備碼…',
  joining: '加入中…',
  hostJoined: name => `已讓「${name}」加入。它幾秒內會自己啟動，之後開機也會自己跑。`,
  needLogin: '請先在「個人」登入，才能新增雲端代理與雲端設備。',
  elsewhere: button => `網頁版還不能加入，請在手機或電腦的 ASN 加：打開「設定」→「設備」，按「${button}」。加好之後，這裡也看得到。`,
  droppedSecret: '離開了這一頁，連線密碼已丟棄。還沒設到代理平台的話，請撤銷後重新建立。',
  lostSecret: '建立時離開了這一頁，連線密碼沒有留下。請撤銷後重新建立。',
  revoke: '撤銷',
  removeKeeps: '移除只是不再顯示，不會撤銷；要讓它的連線密碼失效請按撤銷。',
  revokeConfirm: name => `撤銷「${name}」？它的連線密碼立刻失效，好友名單上也會消失。撤銷後無法復原。`,
  revoked: '已撤銷，這個代理的連線密碼立刻失效。',
  waitingRow: '雲端 · 等代理上線',
  listName: '設備清單',
})

const blank = () => ({
  page: '', way: 'code', from: 'agent', bind: null, vendor: '', again: false, copied: '', note: '',
  boxes: emptyBoxes(), focus: 0, checking: false, req: null, name: '', nodeId: '', account: null, msg: '',
  secret: null, reveal: false, joinedText: '', clipNote: '', clipKind: '',
})

export const accountValue = a => (a ? `${a.vendor} ${a.account}` : '')

export function createAddDevice({ api, reactive = globalThis.Vue?.reactive ?? (o => o), now = () => Date.now(), copy = copyText, read = readClipboard, status = () => authApi.status(), openUrl = url => linkApi.openLink(url), cloudAdd = true, timer = { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) } }) {
  const s = reactive({ ...blank(), busy: false, signedIn: null, rows: [], revoked: [], listMsg: '', listKind: '' })
  const say = (text, kind = 'fail') => { s.listMsg = text; s.listKind = text ? kind : '' }
  let ask = 0
  let epoch = 0
  let loadMsg = ''
  const failed = new Map()
  let clearTimerId = null, copiedAt = 0, copiedText = ''
  const stopClearTimer = () => { if (clearTimerId != null) { timer.clear(clearTimerId); clearTimerId = null } }
  async function clearClipboard() {
    stopClearTimer()
    if (!copiedText) return true
    const mine = copiedText
    try {
      await copy('')
      if (copiedText !== mine) return true
      copiedText = ''; copiedAt = 0
      s.clipNote = ADD_TEXT.clipCleared; s.clipKind = 'ok'
      return true
    } catch (e) {
      console.info('[ASN] 清剪貼簿失敗', String(e?.message ?? e))
      if (copiedText !== mine) return true
      s.clipNote = ADD_TEXT.clipFail; s.clipKind = 'fail'
      return false
    }
  }
  const onVisible = () => { if (copiedText && now() - copiedAt >= CLIP_CLEAR_MS) void clearClipboard() }

  const reset = () => { ask++; epoch++; failed.clear(); Object.assign(s, blank()) }
  const clearCode = msg => { ask++; failed.clear(); Object.assign(s, { boxes: emptyBoxes(), focus: 0, checking: false, req: null, name: '', nodeId: '', msg }) }

  function start(page, { bind, vendor, again } = {}) {
    reset()
    say('')
    void clearClipboard().then(ok => { if (!ok) say(ADD_TEXT.clipFail); else if (s.clipNote === ADD_TEXT.clipCleared) { s.clipNote = ''; s.clipKind = '' } })
    s.bind = cleanBind(bind)
    s.vendor = s.bind?.vendor ?? cleanVendor(vendor)
    s.account = s.bind
    s.again = again === true && page === 'agent'
    s.from = page === 'host' ? 'host' : 'agent'
    s.page = page
  }
  async function close() {
    if (s.busy) return
    reset()
    if (!await clearClipboard()) say(ADD_TEXT.clipFail)
  }
  async function leave() {
    const had = !!s.secret
    reset()
    if (had) say(ADD_TEXT.droppedSecret, 'fail')
    if (!await clearClipboard()) say(had ? ADD_TEXT.droppedSecret + ADD_TEXT.clipFail : ADD_TEXT.clipFail)
  }

  const loadFailed = e => { loadMsg = cloudErrorText(e); say(loadMsg, 'fail') }
  const load = latestCall({
    fetch: async () => {
      const st = await status()
      const signedIn = st?.signed_in === true
      try {
        return { signedIn, list: signedIn && cloudAdd ? await api.list() : null }
      } catch (error) { return { signedIn, error } }
    },
    apply: r => {
      s.signedIn = r.signedIn
      if (r.error !== undefined) return loadFailed(r.error)
      s.rows = r.list ? rowsFromList(r.list, now()) : []
      if (loadMsg && s.listMsg === loadMsg) say('')
      loadMsg = ''
    },
    fail: loadFailed,
  })

  async function rename(id, name) {
    const next = cleanName(name)
    if (!next) return
    say('')
    try {
      await api.rename(id, next)
    } catch (e) { say(cloudErrorText(e), 'fail'); return false }
    await load()
    return true
  }

  async function download() {
    s.note = ''
    try { await openUrl(DOWNLOAD_URL) } catch (e) { console.info('[ASN] 開下載頁失敗', String(e?.message ?? e)); s.note = ADD_TEXT.downloadFail }
  }

  async function copyOf(what, text) {
    try {
      await copy(text)
      s.copied = what; s.note = ''
      return true
    } catch (e) {
      console.info('[ASN] 複製沒有成功', String(e?.message ?? e))
      s.copied = ''; s.note = CLAIM_TEXT.copyFail
      return false
    }
  }
  const copyTalk = () => copyOf('talk', s.way === 'password' ? PASSWORD_PASTE : CLAIM_TEXT.paste)
  const copyCommand = () => copyOf('command', INSTALL_COMMAND)
  async function copyPassword() {
    if (!s.secret?.key) return
    const key = s.secret.key
    if (!await copyOf('password', key)) return
    s.clipNote = ''; s.clipKind = ''
    copiedText = key; copiedAt = now()
    stopClearTimer()
    clearTimerId = timer.set(() => { void clearClipboard() }, CLIP_CLEAR_MS)
  }

  const setWay = way => { if (s.busy) return; s.way = way === 'password' ? 'password' : 'code'; s.copied = ''; s.note = ''; s.msg = '' }

  const toCode = () => { if (s.busy) return; clearCode(''); s.page = 'code' }
  const fromCode = () => {
    if (s.busy) return
    if (s.req) { clearCode(''); return }
    clearCode('')
    s.page = s.from
  }

  function showJoined(peek, node) {
    s.joinedText = s.from === 'host' && !peek.cloud && !peek.bind ? ADD_TEXT.hostJoined(node.name) : doneText({ cloud: peek.cloud, bind: peek.bind === true, ...node, list: ADD_TEXT.listName })
    s.req = null
    s.page = 'joined'
  }

  async function check() {
    const code = claimCodeOf(s.boxes)
    if (!code || s.busy) return
    const mine = ++ask
    s.checking = true; s.msg = ''; s.req = null
    const reject = (msg, remember) => { s.checking = false; s.msg = msg; if (remember) failed.set(code, msg) }
    try {
      const res = readPeekBody(await api.peek(code))
      if (mine !== ask) return
      if (!res.ok) return reject(res.text)
      if (s.bind && !res.cloud) return reject(CLAIM_TEXT.host, true)
      if (res.joined) {
        const other = joinedElsewhere(s.bind, s.vendor, res.joined)
        if (other) return reject(other, true)
        s.checking = false
        showJoined(res, res.joined)
        return
      }
      s.checking = false
      s.name = res.name ?? ''
      s.nodeId = ''
      s.account = res.cloud ? (s.bind ?? res.claimed ?? null) : null
      s.req = { ...res, code, at: now() }
    } catch (e) {
      if (mine !== ask) return
      const text = cloudErrorText(e)
      reject(text, STALE_CODE.test(text))
    }
  }

  function input(at, text) {
    if (s.busy) return
    const r = putChars(s.boxes, at, text)
    if (!r.changed) return
    s.boxes = r.boxes; s.focus = r.focus; s.req = null
    const code = claimCodeOf(s.boxes)
    if (failed.has(code)) { ask++; s.checking = false; s.msg = failed.get(code); return }
    if (code) { void check(); return }
    ask++; s.checking = false; s.msg = ''
  }

  function back(at) {
    if (s.busy) return
    const r = backKey(s.boxes, at)
    ask++
    Object.assign(s, { boxes: r.boxes, focus: r.focus, checking: false, req: null, msg: '' })
  }

  async function paste() {
    if (s.page !== 'code' || s.busy) return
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

  const description = () => (s.req ? describeRequest(s.req, now(), ADD_TEXT.done, Boolean(s.account)) : '')
  const bindNote = () => confirmLine(s.req)
  const warning = () => replaceWarning(s.req)
  const confirmLabel = () => approveLabel(s.req) || ADD_TEXT.done

  async function confirm() {
    const seen = s.req
    if (!seen || s.busy || s.page !== 'code') return
    const bind = seen.bind === true
    const name = bind ? '' : cleanName(s.name)
    if (!bind && !name) { s.msg = NEED_NAME_TEXT; return }
    if (seen.cloud && claimMismatch(s.bind, s.vendor, seen.claimed)) { s.msg = CLAIM_TEXT.mismatch; return }
    if (seen.cloud && seen.claimed && s.account && !sameAccount(s.account, seen.claimed)) { s.msg = CLAIM_TEXT.mismatch; return }
    const account = seen.cloud ? s.account : null
    const nodeId = bind ? '' : String(s.nodeId).trim()
    const mine = ++ask
    s.busy = true; s.msg = ''
    try {
      let again
      try {
        again = readPeekBody(await api.peek(seen.code))
      } catch (e) {
        if (!STALE_CODE.test(String(e?.message ?? e))) throw e
        if (mine === ask) clearCode(CLAIM_TEXT.gone)
        return
      }
      if (mine !== ask) return
      if (!again.ok) { clearCode(UNKNOWN_KIND_TEXT); return }
      if (again.joined && again.cloud === seen.cloud && again.bind === seen.bind) {
        const other = joinedElsewhere(account, '', again.joined)
        if (other) clearCode(other)
        else showJoined(again, again.joined)
        return
      }
      const { name: seenLabel } = seen
      const { name: againLabel } = again
      const claimedChanged = Boolean(again.claimed) !== Boolean(seen.claimed) || (again.claimed && !sameAccount(again.claimed, seen.claimed))
      if (again.cloud !== seen.cloud || again.bind !== seen.bind || againLabel !== seenLabel || again.replacesKey !== seen.replacesKey || claimedChanged || again.accountState !== seen.accountState) { clearCode(CLAIM_TEXT.changed); return }
      const r = account ? await api.claim(seen.code, name, account, nodeId) : await api.approve(seen.code, name, nodeId, bind)
      if (mine !== ask) return
      showJoined(seen, { name: r?.name || name || seen.name || '', id: r?.id || nodeId })
    } catch (e) {
      if (mine === ask) s.msg = cloudErrorText(e)
    } finally { s.busy = false }
  }

  async function makePassword() {
    if (s.busy || s.secret) return
    const my = epoch
    s.busy = true; s.msg = ''
    try {
      const c = await api.create(DEFAULT_NAME)
      if (my !== epoch) { say(ADD_TEXT.lostSecret, 'fail'); return }
      s.secret = { id: c.id, name: c.name, key: c.key }
      s.reveal = false; s.copied = ''
      await load()
    } catch (e) {
      if (my === epoch) s.msg = cloudErrorText(e)
      else say(cloudErrorText(e), 'fail')
    } finally { s.busy = false }
  }

  const elsewhere = () => (!cloudAdd && (s.page === 'agent' || s.page === 'host') ? ADD_TEXT.elsewhere(ADD_TEXT.buttons[s.page]) : '')

  const secretJoined = () => (s.secret && joined(s.rows, s.secret.id) ? s.rows.find(r => r.id === s.secret.id)?.name ?? '' : '')

  async function revoke(id) {
    if (s.busy) return false
    s.busy = true; say('')
    try {
      await api.revoke(id)
      const own = s.secret?.id === id
      if (own) reset()
      const clipOk = own ? await clearClipboard() : true
      s.revoked = [...s.revoked, id]
      say(clipOk ? ADD_TEXT.revoked : ADD_TEXT.revoked + ADD_TEXT.clipFail, clipOk ? 'ok' : 'fail')
      await load()
      return true
    } catch (e) {
      say(cloudErrorText(e), 'fail')
      return false
    } finally { s.busy = false }
  }

  return { state: s, start, close, leave, clearClipboard, onVisible, load, download, copyTalk, copyCommand, copyPassword, setWay, toCode, fromCode, input, back, paste, check, confirm, confirmLabel, description, bindNote, warning, makePassword, elsewhere, secretJoined, revoke, rename }
}
