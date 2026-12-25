export const CHECK_MS = 6 * 60 * 60 * 1000
export const CHECK_RETRY_MS = Object.freeze([60_000, 300_000, 1_800_000])
export function createCheckRetry({ run, schedule = setTimeout, clear = clearTimeout, waits = CHECK_RETRY_MS }) {
  let timer = null, fails = 0
  const stop = () => { if (timer !== null) clear(timer); timer = null }
  return {
    failed() { stop(); timer = schedule(() => { timer = null; run() }, waits[Math.min(fails++, waits.length - 1)]) },
    ok() { stop(); fails = 0 },
  }
}

export const parseVersion = v => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}
export const compareVersions = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1
  return 0
}
export const isNewer = (remote, current) => compareVersions(remote, current) === 1

export const autoCheckFromSaved = v => v !== false

export const firstLine = (notes, max = 60) => {
  const line = String(notes ?? '').split(/\r?\n/).map(s => s.trim().replace(/^[-*]\s+/, '')).find(Boolean) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export const updateNoticeText = info => {
  if (!info?.version) return ''
  const line = firstLine(info.notes)
  return line ? `有新版本 ${info.version}：${line}` : `有新版本 ${info.version}`
}

export const progressText = (done, total) => {
  const mb = n => (n / 1048576).toFixed(1)
  if (!Number.isFinite(done) || done < 0) return '下載中…'
  if (Number.isFinite(total) && total > 0) return `下載中 ${Math.min(100, Math.floor((done / total) * 100))}%（${mb(done)} / ${mb(total)} MB）`
  return `下載中 ${mb(done)} MB`
}

export const progressPct = (done, total) => (Number.isFinite(done) && done >= 0 && Number.isFinite(total) && total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : null)

export const initialUpdateState = () => ({ phase: 'idle', info: null, done: 0, total: null, error: '', hidden: false })
const staysHidden = (st, info, manual) => !manual && st.hidden === true && st.info?.version === info.version
export const withAvailable = (st, info, manual = false) => (st.phase === 'installing' ? st : info ? { phase: 'available', info, done: 0, total: null, error: '', hidden: staysHidden(st, info, manual) } : initialUpdateState())
export const withHidden = st => ({ ...st, hidden: true })
export const updateBarOn = (st, phase) => st.phase === phase && st.hidden !== true
export const withInstalling = st => (st.info ? { ...st, phase: 'installing', done: 0, total: null, error: '', hidden: false } : st)
export const withProgress = (st, p) => (st.phase === 'installing' ? { ...st, done: Number(p?.done) || 0, total: Number.isFinite(p?.total) ? p.total : null } : st)
export const withFailure = (st, message) => ({ ...st, phase: 'failed', error: String(message || '更新失敗'), hidden: false })

const UPDATE_STEP = /^(無法檢查更新|檢查更新失敗|下載或驗簽失敗|安裝失敗)：([\s\S]*)$/
const NET_ERROR = /error sending request|connect|timed? ?out|dns|network|resolve/i
export const UPDATE_ERROR_TEXT = Object.freeze({
  checkOffline: '連不上更新的伺服器，請檢查網路後再試',
  check: '現在查不到有沒有新版，請稍後再試',
  verify: '下載的檔案核對不過，沒有安裝，請再試一次',
  download: '新版沒有下載完，請檢查網路後再試',
  denied: '沒有權限更新 ASN 所在的資料夾，請重新下載安裝檔來裝',
  install: '新版沒有裝起來，請再試一次',
})
export const updateErrorText = raw => {
  const s = String(raw ?? '').trim()
  const m = UPDATE_STEP.exec(s)
  if (!m) return /https?:|error/i.test(s) ? UPDATE_ERROR_TEXT.install : s
  const [, step, why] = m
  if (step === '安裝失敗') return /permission denied|os error (5|13)\b/i.test(why) ? UPDATE_ERROR_TEXT.denied : UPDATE_ERROR_TEXT.install
  if (step === '下載或驗簽失敗') return /signature|minisign/i.test(why) ? UPDATE_ERROR_TEXT.verify : UPDATE_ERROR_TEXT.download
  return NET_ERROR.test(why) ? UPDATE_ERROR_TEXT.checkOffline : UPDATE_ERROR_TEXT.check
}

export const manualResultText = (info, current) => (info ? `有新版本 ${info.version}（目前 ${current}），請按名單上方的「更新」。` : `目前已是最新版（${current}）。`)

export const formatCheckTime = (ms, now = Date.now()) => {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms), p = x => String(x).padStart(2, '0')
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? `今天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

export const updateStatus = ({ checking, installing, phase, info, lastCheck, error, current, hidden } = {}, now = Date.now()) => {
  const when = formatCheckTime(lastCheck, now)
  const lines = [`目前版本 ${current ?? ''}`.trim(), when ? `最後檢查：${when}` : '尚未檢查過']
  if (checking) return { tone: 'busy', head: '檢查中…', lines }
  if (installing || phase === 'installing') return { tone: 'busy', head: '下載安裝中…', lines }
  if (error) return { tone: 'err', head: `檢查失敗：${error}`, lines }
  if (phase === 'available' && info?.version && hidden) return { tone: 'new', head: `有新版 ${info.version}，按「立即檢查」就會再出現「更新」`, lines }
  if (phase === 'available' && info?.version) return { tone: 'new', head: `有新版 ${info.version}，請按名單上方的「更新」`, lines }
  if (phase === 'failed') return { tone: 'err', head: hidden ? '上次更新失敗，按「立即檢查」再試一次' : '上次更新失敗，可按名單上方的「重試」', lines }
  return lastCheck ? { tone: 'ok', head: '已是最新版', lines } : { tone: 'idle', head: '按「立即檢查」看有沒有新版', lines }
}
