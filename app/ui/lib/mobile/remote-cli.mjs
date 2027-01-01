import { plainReported } from '../notice/plain-errors.mjs'
import { POLL_MS as SETUP_POLL_MS, SETUP_TEXT, setupErrorText, setupLeadOf, setupStateOf, setupStep } from './mobile-setup.mjs'
import { LOGIN_TEXT, POLL_MS as LOGIN_POLL_MS, VENDORS as LOGIN_VENDORS, fetchView, loginErrorText, requestView, secondsLeft } from './mobile-device-login.mjs'

const otherPc = d => Boolean(d) && !d.self && !d.phone && d.online && d.cloud !== true
const vendorsOf = d => [...(d.vendors ?? []), ...(d.missing ?? [])]
const loginKeys = d => vendorsOf(d).filter(v => Object.hasOwn(LOGIN_VENDORS, v.key) && v.login?.kind === 'remote').map(v => v.key)

export const remoteLoginTargets = devs => (Array.isArray(devs) ? devs : []).filter(otherPc).flatMap(d => loginKeys(d).map(vendor => ({ node: d.key, label: d.label, vendor })))

export function remoteDeviceActs(d, installUi) {
  if (!otherPc(d)) return { install: false, login: [] }
  return { install: installUi === true && vendorsOf(d).some(v => v.key === 'claude' && v.action?.kind === 'remote'), login: loginKeys(d) }
}

export function createRemoteSetup({ api, reactive, now = () => Date.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const fresh = () => ({ node: '', stage: 'idle', since: 0, saw: false, reached: false, fails: 0, lead: '', text: '', note: '', ok: false })
  const st = reactive(fresh())
  let timer = null
  let gen = 0
  const stop = () => { gen++; if (timer !== null) { clearIntervalFn(timer); timer = null } }
  const reset = () => { stop(); Object.assign(st, fresh()) }
  const finish = (text, ok, note = '') => { stop(); Object.assign(st, { stage: 'done', ok, text, note }) }
  const ask = node => { reset(); Object.assign(st, { node: String(node ?? ''), stage: 'confirm' }) }
  const no = () => { if (st.stage === 'confirm') reset() }
  const poll = async () => {
    const node = st.node
    const g = gen
    if (!node || st.stage !== 'waiting') return
    let res = { ok: true, st: null }
    try { res = { ok: true, st: setupStateOf((await api.remoteStatus())?.nodes, node) } } catch { res = { ok: false } }
    if (g !== gen || st.node !== node || st.stage !== 'waiting') return
    const { next, view } = setupStep({ since: st.since, saw: st.saw, reached: st.reached, fails: st.fails }, res, now())
    Object.assign(st, { saw: next.saw, reached: next.reached, fails: next.fails })
    if (!view) return
    if (view.done) return finish(view.text, view.ok, view.note)
    Object.assign(st, { text: view.text, note: view.note, ok: view.ok })
  }
  const yes = async () => {
    if (st.stage !== 'confirm') return
    const node = st.node
    const g = gen
    Object.assign(st, { stage: 'sending', text: SETUP_TEXT.sending })
    let sent = null
    try { sent = await api.remoteRequest(node, false) } catch (e) { if (g === gen) finish(setupErrorText(e), false); return }
    if (g !== gen) return
    Object.assign(st, { stage: 'waiting', since: now(), text: SETUP_TEXT.pending, lead: setupLeadOf(sent) })
    timer = setIntervalFn(() => void poll(), SETUP_POLL_MS)
    void poll()
  }
  return { st, ask, no, yes, close: reset, reset, poll }
}

export function createRemoteLogin({ api, reactive, openLink, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  const fresh = () => ({ node: '', vendor: '', stage: 'idle', rid: '', text: '', ok: false, url: '', code: '', exp: 0, name: '', left: 0, openErr: '' })
  const st = reactive(fresh())
  let timer = null
  let gen = 0
  const cancel = rid => { if (rid) void Promise.resolve().then(() => api.deviceCancel(rid)).catch(e => console.info('[ASN] 取消替別台登入失敗', String(e?.message ?? e))) }
  const stop = () => {
    gen++
    if (timer !== null) { clearIntervalFn(timer); timer = null }
    cancel(st.rid)
  }
  const wipe = () => { Object.assign(st, { url: '', code: '', exp: 0, left: 0 }) }
  const reset = () => { stop(); Object.assign(st, fresh()) }
  const end = (text, ok = false) => { stop(); wipe(); Object.assign(st, { stage: 'done', rid: '', text, ok }) }
  const ask = (node, vendor) => { if (!Object.hasOwn(LOGIN_VENDORS, vendor)) return; reset(); Object.assign(st, { node: String(node ?? ''), vendor, stage: 'confirm' }) }
  const no = () => { if (st.stage === 'confirm') reset() }
  const tick = async () => {
    const { node, rid } = st
    const g = gen
    if (st.stage === 'show') {
      st.left = secondsLeft(st.exp)
      if (!st.left) return end(LOGIN_TEXT.expired)
      let s = null
      try { s = setupStateOf((await api.remoteStatus())?.nodes, node) } catch (e) { console.info('[ASN] 讀不到替別台登入的結果', String(e?.message ?? e)); return }
      if (g !== gen || st.node !== node || st.stage !== 'show') return
      if (s && (s.state === 'done' || s.state === 'failed')) end(plainReported(s.detail) || (s.state === 'done' ? LOGIN_TEXT.doneOk : LOGIN_TEXT.failed), s.state === 'done')
      return
    }
    if (st.stage !== 'waiting' || !rid) return
    let r = null
    try { r = await api.deviceFetch(rid) } catch (e) { console.info('[ASN] 取不到登入代碼', String(e?.message ?? e)); return }
    if (g !== gen || st.rid !== rid || st.stage !== 'waiting') return
    const v = fetchView(r, st.vendor)
    if (v.stage === 'show') { Object.assign(st, { stage: 'show', url: v.url, code: v.code, exp: v.exp, name: v.name, left: secondsLeft(v.exp), openErr: '' }); return }
    if (v.stage === 'done') return end(v.text, v.ok)
    st.text = v.text
  }
  const yes = async () => {
    if (st.stage !== 'confirm') return
    const { node, vendor } = st
    const g = gen
    Object.assign(st, { stage: 'sending', text: LOGIN_TEXT.sending })
    let r = null
    try { r = await api.deviceRequest(node, vendor) } catch (e) { if (g === gen) end(loginErrorText(e)); return }
    const v = requestView(r)
    if (g !== gen) return cancel(v.rid)
    if (v.stage === 'done') return end(v.text)
    Object.assign(st, { stage: 'waiting', rid: v.rid, text: v.text })
    timer = setIntervalFn(() => void tick(), LOGIN_POLL_MS)
    void tick()
  }
  const openPage = async () => {
    const url = st.url
    if (!url) return
    st.openErr = ''
    try { await openLink(url) } catch { st.openErr = LOGIN_TEXT.openFail }
  }
  const hidden = () => { if (['sending', 'waiting', 'show'].includes(st.stage)) end(LOGIN_TEXT.expired) }
  return { st, ask, no, yes, close: reset, reset, tick, openPage, hidden }
}

export function createRemoteCli({ api, reactive, openLink, screen = null, setIntervalFn, clearIntervalFn }) {
  const timers = { ...(setIntervalFn ? { setIntervalFn } : {}), ...(clearIntervalFn ? { clearIntervalFn } : {}) }
  const setup = createRemoteSetup({ api, reactive, ...timers })
  const login = createRemoteLogin({ api, reactive, openLink, ...timers })
  screen?.onVisibility?.(() => { if (!screen.visible()) login.hidden() })
  const leave = node => {
    if (setup.st.node === node) setup.reset()
    if (login.st.node === node) login.reset()
  }
  return { setup, login, leave, LOGIN_TEXT, LOGIN_VENDORS, SETUP_TEXT }
}
