import { t } from '../i18n/t.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'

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

export const UPDATE_FAIL = Object.freeze({
  net: '連不上下載的地方，請檢查網路後再試一次。',
  site: '下載的地方暫時沒有回應，請稍後再試一次。',
  broken: '下載的檔案不完整，沒有安裝，請再試一次。',
  denied: '這台電腦不讓 ASN 安裝，請關掉 ASN 再開一次，或到官網下載安裝檔。',
  other: '沒有完成，請稍後再試一次。',
})
const FAIL_WHY = [
  [/signature|minisign|base64|驗簽不符/i, 'broken'],
  [/denied|permission|os error 5\b|EACCES|拒絕存取/i, 'denied'],
  [/sending request|connect|dns|timed? ?out|network|decoding response|連線|連不上|逾時/i, 'net'],
  [/status: ?\d|valid release|HTTP [45]\d\d|json/i, 'site'],
]
export function updateFailText(e) {
  const s = plainMessage(e)
  const why = FAIL_WHY.find(([re]) => re.test(s))
  if (why) return UPDATE_FAIL[why[1]]
  return /[A-Za-z]{3,} [A-Za-z]{2,}|_|--/.test(s) ? UPDATE_FAIL.other : s
}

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
  if (phase === 'available' && info?.version && hidden) return { tone: 'new', head: t('update.available_closed', { version: info.version }), lines }
  if (phase === 'available' && info?.version) return { tone: 'new', head: `有新版 ${info.version}，請按名單上方的「更新」`, lines }
  if (phase === 'failed') return { tone: 'err', head: hidden ? t('update.failed_closed') : '上次更新失敗，可按名單上方的「重試」', lines }
  return lastCheck ? { tone: 'ok', head: '已是最新版', lines } : { tone: 'idle', head: '按「立即檢查」看有沒有新版', lines }
}
