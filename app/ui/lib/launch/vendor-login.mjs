import { t } from '../i18n/t.mjs'

export const VENDOR_LOGIN_POLL_MS = Object.freeze({ here: 5000, there: 15000 })
export const VENDOR_LOGIN_GIVE_UP_MS = 5 * 60 * 1000

export const VENDOR_LOGIN_CLI = Object.freeze({ claude: 'claude auth login', codex: 'codex login', grok: 'grok login', deepseek: 'dsh web --port 0', minimax: 'mcode login' })

export const VENDOR_LOGIN_TEXT = Object.freeze({
  go: (label) => t('launch_login.go', { label }),
  get back() { return t('launch_login.back') },
  why: (label) => t('launch_login.why', { label }),
  get open() { return t('launch_login.open') },
  get opening() { return t('launch_login.opening') },
  get recheck() { return t('launch_login.recheck') },
  get watching() { return t('launch_login.watching') },
  get watchingThere() { return t('launch_login.watching_there') },
  get gaveUp() { return t('launch_login.gave_up') },
  openFailed: (why) => t('launch_login.open_failed', { why }),
  get openHere() { return t('launch_login.open_here') },
  get openPi() { return t('launch_login.open_pi') },
  onScreen: (label) => t('launch_login.on_screen', { label }),
  inPi: (label) => t('launch_login.in_pi', { label }),
  goThere: (device) => t('launch_login.go_there', { device }),
  runThere: (cmd, label) => t('launch_login.run_there', { cmd, label }),
  piThere: (label) => t('launch_login.pi_there', { label }),
  get autoBack() { return t('launch_login.auto_back') },
  get autoBackThere() { return t('launch_login.auto_back_there') },
})

export function vendorLoginPlan(row, { local = false, device = '' } = {}) {
  const T = VENDOR_LOGIN_TEXT
  const label = String(row?.label ?? '')
  const viaPi = row?.viaPiOnly === true
  if (local) return { tool: viaPi ? 'pi' : String(row?.toolId ?? row?.id ?? ''), canOpen: true, steps: [viaPi ? T.openPi : T.openHere, viaPi ? T.inPi(row?.loginAs ?? label) : T.onScreen(label), T.autoBack] }
  return { tool: '', canOpen: false, steps: [T.goThere(device), viaPi ? T.piThere(row?.loginAs ?? label) : T.runThere(VENDOR_LOGIN_CLI[row?.id] ?? row?.id ?? '', label), T.autoBackThere] }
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
    try { await check(t) } catch (e) { log(`sign-in check failed: ${t.id}`, e) }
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
      log(`sign-in window failed: ${id}`, e)
      if (s.id === id) s.error = VENDOR_LOGIN_TEXT.openFailed(errorText(e))
    } finally { if (s.id === id) s.opening = false }
  }
  return { state: s, start, back, recheck: () => (s.id ? watch() : undefined), openWindow }
}
