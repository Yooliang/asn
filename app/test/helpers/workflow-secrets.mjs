// 發版 workflow 守門共用的 secret 判斷（#2770、#2782）。五份守門（Linux、電腦版、手機版、演練檔、官網部署）都只呼叫這一支，不各抄正則、不各自維護名稱白名單。
// 吃「原文」（不是已剝註解的文字），自己正規化換行、剝註解（與各守門的 strip 同一條：空白加井字號之後整段丟掉），不解析 ${{ }} 表達式；改用不變量：
//   甲：剝註解不准吃掉任何 secrets 字樣（整行註解本來就不算，其餘被剝掉的字樣一律當有問題）；
//   乙：剝註解後，每個 secrets 字樣（不分大小寫）後面一定要緊接「.」加大寫名稱（[A-Z][A-Z0-9_]*）。
//   丙：原文逐行（不剝註解）：一行裡有 ${{ 的話，從那裡之後的每個 secrets 字樣也要緊接「.」加大寫名稱（保守取捨：整行註解裡提到不合規寫法也會紅）；
//   丁：整份原文（含註解）不准有十六進位跳脫寫法（#2782：以前排除整行註解）；
//   戊：名稱白名單（#2782）：剝註解後出現的每個 secrets.名稱，除了 GITHUB_TOKEN，都要在這份 workflow 的允許名單裡（名單由 SECRET_NAMES 登記，各守門與覆蓋測試都讀同一份；沒登記的檔一個都不准）。
// 唯一例外：run 字串裡的 --components=secrets（金鑰環啟動參數，不是 secret 用法）。
// 不管的事：哪個 job、哪一步可以用哪個名稱（由各守門用解析後的結構判斷）；GITHUB_TOKEN 照舊算合規；secrets: inherit 這類寫法在這裡也會有問題（各守門另有專屬訊息）。
const NO_FULL_COMMENT = s => s.split('\n').filter(l => !/^\s*#/.test(l)).join('\n')
const STRIP = s => s.split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n')
const COUNT = t => (t.match(/\bsecrets\b/gi) ?? []).length
const GOOD_TAIL = /^\.[A-Z][A-Z0-9_]*(?![A-Za-z0-9_])/

export const SECRET_NAMES = {
  '.github/workflows/asn-release.yml': ['ASN_SITE_RECORD_KEY', 'TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD'],
  '.github/workflows/asn-release-linux.yml': ['ASN_SITE_RECORD_KEY', 'TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD'],
  '.github/workflows/asn-release-android.yml': ['ASN_GOOGLE_SERVICES_JSON', 'ASN_PLAY_SA_JSON_B64', 'ASN_PLAY_UPLOAD_JKS', 'ASN_PLAY_UPLOAD_PASSWORD'],
  '.github/workflows/site-deploy.yml': ['FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER'],
  '.github/workflows/download-deploy.yml': ['FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER'],
  '.github/workflows/console-deploy.yml': ['FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER'],
  '.github/workflows/demo-deploy.yml': ['FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER'],
  '.github/workflows/webapp-deploy.yml': ['FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER'],
  '.github/workflows/liff-deploy.yml': ['FIREBASE_SERVICE_ACCOUNT_ASNMESSENGER'],
  '.github/workflows/asn-relay-usage-daily.yml': ['CLOUDFLARE_ANALYTICS_TOKEN'],
}
export const allowedSecrets = file => SECRET_NAMES[file] ?? []

/** workflow 原文裡 secrets 的寫法不合規、或名稱不在 allowed 名單內的片段（訊息陣列），空陣列＝通過 */
export function secretUsageProblems(raw, allowed = []) {
  const text = String(raw).replace(/\r\n/g, '\n')
  const out = []
  const eaten = COUNT(NO_FULL_COMMENT(text)) - COUNT(STRIP(text))
  if (eaten) out.push(`註解剝除吃掉了 ${eaten} 個 secrets 字樣`)
  const code = STRIP(text).replace(/--components=secrets/g, '--components=')
  for (const m of code.matchAll(/\bsecrets\b/gi)) {
    if (!GOOD_TAIL.test(code.slice(m.index + m[0].length))) out.push(`secrets 不是 secrets.大寫名稱：${code.slice(Math.max(0, m.index - 20), m.index + 30).replace(/\s+/g, ' ')}`)
  }
  // 丙：原文逐行（不剝任何註解）：一行裡只要有 ${{，從那個位置之後的每個 secrets 字樣也都要緊接「.」加大寫名稱
  for (const l of text.split('\n')) {
    const i = l.indexOf('${{')
    if (i < 0) continue
    const rest = l.slice(i).replace(/--components=secrets/g, '--components=')
    for (const m of rest.matchAll(/\bsecrets\b/gi)) {
      if (!GOOD_TAIL.test(rest.slice(m.index + m[0].length))) out.push(`secrets 不是 secrets.大寫名稱（原文行內）：${rest.trim().slice(0, 60)}`)
    }
  }
  // 丁：整份原文（含註解）不准用十六進位跳脫寫法（反斜線加 x／u／U 與十六進位數字）
  if (/\\(?:x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/.test(text)) out.push('workflow 內不准用十六進位跳脫寫法')
  // 戊：名稱白名單（剝註解後；secrets 這個詞不分大小寫，名稱也不分大小寫）
  const ok = new Set(['GITHUB_TOKEN', ...allowed.map(x => x.toUpperCase())])
  for (const m of code.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/gi)) {
    if (!ok.has(m[1].toUpperCase())) out.push(`不准引用 secrets.${m[1]}（${allowed.length ? `這份 workflow 只准 ${allowed.join('、')}` : '這份 workflow 不准用任何 secret'}）`)
  }
  return out
}
