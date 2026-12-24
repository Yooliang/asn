export const VENDOR_LOGIN_POLL_MS = Object.freeze({ here: 5000, there: 15000 })
export const VENDOR_LOGIN_GIVE_UP_MS = 5 * 60 * 1000

export const VENDOR_LOGIN_CLI = Object.freeze({ claude: 'claude', codex: 'codex', grok: 'grok login' })

export const VENDOR_LOGIN_TEXT = Object.freeze({
  go: label => `去登入 ${label}`,
  back: '〈 回廠牌列表',
  why: label => `要先登入 ${label}，才能開這一家的夥伴。`,
  open: '開登入視窗',
  opening: '正在開啟…',
  recheck: '重新檢查',
  watching: '正在等你登入完成…',
  watchingThere: '正在等那台電腦回報…',
  gaveUp: '還沒看到登入完成。登入好了就按「重新檢查」。',
  openFailed: why => `登入視窗沒有開起來：${why}`,
  openHere: '按「開登入視窗」，這台電腦會開一個終端機。',
  openPi: '按「開登入視窗」，這台電腦會開啟 pi。',
  onScreen: label => `照終端機裡的畫面登入 ${label}。`,
  inPi: label => `在 pi 裡輸入 /login，選 ${label} 登入。`,
  goThere: device => `到「${device}」那台電腦，開一個終端機。`,
  runThere: (cmd, label) => `輸入 ${cmd}，照畫面登入 ${label}。`,
  piThere: label => `輸入 pi 開啟之後，再輸入 /login，選 ${label} 登入。`,
  autoBack: '登入好之後，這裡會自動回到廠牌列表。',
  autoBackThere: '那台回報登入好之後，這裡會自動回到廠牌列表。',
})

export function vendorLoginPlan(row, { local = false, device = '' } = {}) {
  const T = VENDOR_LOGIN_TEXT
  const label = String(row?.label ?? '')
  const viaPi = row?.viaPiOnly === true
  if (local) return { tool: viaPi ? 'pi' : String(row?.toolId ?? row?.id ?? ''), canOpen: true, steps: [viaPi ? T.openPi : T.openHere, viaPi ? T.inPi(label) : T.onScreen(label), T.autoBack] }
  return { tool: '', canOpen: false, steps: [T.goThere(device), viaPi ? T.piThere(label) : T.runThere(VENDOR_LOGIN_CLI[row?.id] ?? row?.id ?? '', label), T.autoBackThere] }
}

const idle = () => ({ id: '', label: '', node: '', local: false, viaPi: false, tool: '', canOpen: false, steps: [], opening: false, error: '', gaveUp: false })

export function createVendorLogin({ reactive = o => o, open, check, isIn, onDone = () => {}, errorText = e => String(e?.message ?? e), log = () => {}, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id) }) {
  const s = reactive(idle())
  let timer = null
  let turn = 0
  let since = 0
  const halt = () => { turn++; if (timer !== null) { clearTimer(timer); timer = null } }
  const target = () => ({ id: s.id, node: s.node, local: s.local, viaPi: s.viaPi })

  async function look(mine) {
    timer = null
    const t = target()
    try { await check(t) } catch (e) { log(`檢查 ${t.id} 的登入狀態沒成功`, e) }
    if (mine !== turn) return
    if (isIn(t) === true) { back(); onDone(t); return }
    if (now() - since >= VENDOR_LOGIN_GIVE_UP_MS) { s.gaveUp = true; return }
    timer = setTimer(() => void look(mine), t.local ? VENDOR_LOGIN_POLL_MS.here : VENDOR_LOGIN_POLL_MS.there)
  }
  function watch() {
    halt()
    since = now()
    s.gaveUp = false
    return look(turn)
  }
  function start(row, { node = '', local = false, device = '' } = {}) {
    halt()
    Object.assign(s, idle(), { id: row.id, label: row.label, node, local, viaPi: row.viaPiOnly === true }, vendorLoginPlan(row, { local, device }))
    return watch()
  }
  function back() {
    halt()
    Object.assign(s, idle())
  }
  async function openWindow() {
    if (!s.canOpen || s.opening) return
    const id = s.id
    s.opening = true
    s.error = ''
    try {
      await open(s.tool)
      if (s.id === id) void watch()
    } catch (e) {
      log(`開 ${id} 的登入視窗沒成功`, e)
      if (s.id === id) s.error = VENDOR_LOGIN_TEXT.openFailed(errorText(e))
    } finally { if (s.id === id) s.opening = false }
  }
  return { state: s, start, back, recheck: () => (s.id ? watch() : undefined), openWindow }
}
