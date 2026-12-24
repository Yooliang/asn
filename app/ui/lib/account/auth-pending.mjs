import { t } from '../i18n/t.mjs'
export const AUTH_PENDING_MS = 180000
export const AUTH_PENDING_POLL_MS = 10000
export const AUTH_PENDING_TEXT = Object.freeze({
  get pending() { return t('auth_pending.pending') },
  get timeout() { return t('auth_pending.timeout') },
  get failed() { return t('auth_pending.failed') },
})
const NOTE_KIND = Object.freeze({ pending: 'busy', timeout: 'empty', failed: 'fail' })

const claudeOf = report => (report?.accounts ?? []).filter(a => a?.email && (a.vendor ?? 'claude') === 'claude')
const healthy = a => a.login_failed !== true

export function createAuthPending({ read = () => undefined, reload = async () => {}, reactive = o => o, now = () => Date.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval, log = (...a) => console.info(...a) } = {}) {
  const state = reactive({ byNode: {} })
  let timer = null

  const waiting = () => Object.values(state.byNode).some(e => e.phase === 'pending')
  const stop = () => { if (timer !== null) { clearIntervalFn(timer); timer = null } }
  const end = (node, phase) => {
    if (phase === 'ok') delete state.byNode[node]
    else state.byNode[node] = { ...state.byNode[node], phase }
    if (!waiting()) stop()
  }

  const confirms = (e, report) => {
    const wanted = [e.account, ...e.lost]
    return claudeOf(report).some(a => healthy(a) && (wanted.includes(a.email) || !e.ok.includes(a.email)))
  }

  function observe(node, report) {
    const e = state.byNode[node]
    if (!e || !report || report.error) return
    if (e.phase !== 'pending') {
      if (confirms(e, report)) end(node, 'ok')
      return
    }
    const at = report.reportedAt ?? ''
    if (!at || at === e.seenAt) return
    if (confirms(e, report)) return end(node, 'ok')
    state.byNode[node] = { ...e, seenAt: at, bad: e.bad + 1 }
    if (e.bad + 1 >= 2) end(node, 'failed')
  }

  async function tick() {
    for (const [node, e] of Object.entries(state.byNode)) {
      if (e.phase !== 'pending') continue
      try { await reload(node) } catch (err) { log('[ASN] 授權確認中重讀回報沒成功', String(err?.message ?? err)) }
      observe(node, read(node))
      const cur = state.byNode[node]
      if (cur?.phase === 'pending' && now() - cur.since >= AUTH_PENDING_MS) end(node, 'timeout')
    }
  }

  function start(node, account = '') {
    const id = String(node ?? '')
    if (!id) return
    const report = read(id)
    const list = claudeOf(report)
    state.byNode[id] = {
      phase: 'pending', account: String(account ?? ''), since: now(), seenAt: report?.reportedAt ?? '', bad: 0,
      lost: list.filter(a => !healthy(a)).map(a => a.email), ok: list.filter(healthy).map(a => a.email),
    }
    if (timer === null) timer = setIntervalFn(() => void tick(), AUTH_PENDING_POLL_MS)
  }

  function mark(reports) {
    const marked = Object.entries(state.byNode).filter(([node, e]) => reports?.[node] && !confirms(e, reports[node]))
    if (!marked.length) return reports
    const out = { ...reports }
    for (const [node, e] of marked) {
      const authState = { phase: e.phase, kind: NOTE_KIND[e.phase], text: AUTH_PENDING_TEXT[e.phase], ...(e.account ? { account: e.account } : {}) }
      const accounts = (out[node].accounts ?? []).map(a => (e.lost.includes(a.email) && a.login_failed === true ? { ...a, auth_state: authState } : a))
      out[node] = { ...out[node], accounts, authState }
    }
    return out
  }

  function settle() {
    for (const node of Object.keys(state.byNode)) observe(node, read(node))
  }

  return { state, start, observe, settle, tick, mark, stop }
}
