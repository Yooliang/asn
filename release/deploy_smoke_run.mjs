import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { createBackend, FORBIDDEN_CODE, SIGNED_OUT_CODE } from '../app/ui/lib/web/web-backend.mjs'
import { CREDENTIAL_KEY } from '../app/ui/lib/account/browser-credential.mjs'
import { WEB_DEVICE_KEY, WEB_DEVICE_PATTERN } from '../app/ui/lib/web/web-session.mjs'
import { WEBAPP_BASES } from '../site_webapp/deploy.mjs'
import { runSmoke } from './deploy_smoke.mjs'

export const WEBAPP_ORIGIN = WEBAPP_BASES.at(-1)

export const USAGE = [
  '用法：node release/deploy_smoke_run.mjs --login-file <檔案> [--keep-login] [--dry-run]',
  '  --login-file：從網頁版瀏覽器的 localStorage 抄出來的 JSON，要有 asnBrowserCredential 與 asnWebDevice 兩欄（步驟見 docs/release/部署後煙測-6880.md）',
  '  --keep-login：不做最後的登出檢查（#4376），這個網頁登入留著',
  '  --dry-run：只印要做哪些檢查，不連後台',
]

export function parseArgs(argv) {
  const out = { loginFile: '', keepLogin: false, dryRun: false, bad: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--keep-login') out.keepLogin = true
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--login-file' && argv[i + 1]) out.loginFile = argv[++i]
    else out.bad = a
  }
  if (!out.bad && !out.dryRun && !out.loginFile) out.bad = '--login-file'
  return out
}

export function loginFromJson(text) {
  let doc
  try { doc = JSON.parse(text) } catch { return { error: '登入檔不是 JSON' } }
  let cred = doc?.[CREDENTIAL_KEY]
  if (typeof cred === 'string') { try { cred = JSON.parse(cred) } catch { return { error: `${CREDENTIAL_KEY} 不是 JSON` } } }
  const device = doc?.[WEB_DEVICE_KEY]
  if (typeof cred?.access !== 'string' || cred.access === '') return { error: `${CREDENTIAL_KEY} 沒有 access` }
  if (typeof device !== 'string' || !WEB_DEVICE_PATTERN.test(device)) return { error: `${WEB_DEVICE_KEY} 格式不對` }
  return { access: cred.access, device }
}

export function webCall(backend) {
  return async (action, body) => {
    try {
      const out = await backend.call(action, body === undefined ? {} : { body })
      return { ok: true, status: 200, code: '', body: out }
    } catch (e) {
      if (e?.code === SIGNED_OUT_CODE) return { ok: false, status: 401, code: 'unauthorized', body: null }
      if (e?.code === FORBIDDEN_CODE) return { ok: false, status: 403, code: 'web_forbidden', body: null }
      return { ok: false, status: Number.isInteger(e?.status) ? e.status : 0, code: typeof e?.backendCode === 'string' ? e.backendCode : '', body: null }
    }
  }
}

export const withWebappOrigin = fetchFn => (url, init = {}) => fetchFn(url, { ...init, headers: { ...(init.headers ?? {}), origin: WEBAPP_ORIGIN } })

export const stampOf = d => d.toISOString().replace(/\D/g, '').slice(2, 12)

export async function main({ argv = process.argv.slice(2), readFile = p => fs.readFileSync(p, 'utf8'), fetchFn = (...a) => globalThis.fetch(...a), log = console.log, now = () => new Date() } = {}) {
  const args = parseArgs(argv)
  if (args.bad) { for (const l of USAGE) log(l); return 2 }
  const stamp = stampOf(now())
  if (args.dryRun) { await runSmoke({ call: null, log, stamp, dryRun: true, logout: !args.keepLogin }); return 0 }
  const login = loginFromJson(readFile(args.loginFile))
  if (login.error) { log(`登入檔讀不懂：${login.error}`); return 2 }
  const session = { signedIn: () => true, token: () => login.access, deviceId: () => login.device }
  const backend = createBackend({ base: RELAY_URL, session, fetchFn: withWebappOrigin(fetchFn), log: () => {} })
  const out = await runSmoke({ call: webCall(backend), log, stamp, logout: !args.keepLogin })
  const bad = out.results.filter(r => !r.pass).length + out.cleanup.filter(c => !c.ok).length
  log(bad ? `有 ${bad} 項沒過或沒收乾淨` : '自動查的都過了，手動那幾行照文件做')
  return bad ? 1 : 0
}

if (isMainScript(import.meta.url)) process.exitCode = await main()
