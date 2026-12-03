// 安卓「自行安裝版」發版（release-android.mjs）用到的純邏輯：APK 檔名、網址、android.json、versionCode。不碰檔案系統、不碰金鑰。
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { UPDATE_BASE, changelogFirstSection } from './release-lib.mjs'

export const ANDROID_JSON = 'android.json'

// 開子行程的函式（release-android.mjs、release-play.mjs 共用；這裡只產生函式、不動作）：結束碼不是 0 就呼叫 fail。root、env、fail 由各腳本傳（env 內容與 fail 訊息兩邊不同）
export const makeRun = ({ root, env, fail }) => (cmd, args) => { const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env, shell: false }); if (r.status !== 0) fail(`${path.basename(cmd)} 失敗（結束碼 ${r.status}）`) }

/** google-services.json 相對於 relay/asn 的位置（建置機才有，不進 repo） */
export const GOOGLE_SERVICES_REL = 'src-tauri/gen/android/app/google-services.json'
/**
 * 發版前後要不要警告「這次沒有推播」：沒有 google-services.json 時 Gradle 會跳過 Firebase，App 照樣建得出來但收不到推播。
 * exists＝那個檔在不在。回警告文字，有檔就回 null。
 */
export const pushConfigWarning = exists => (exists ? null
  : `⚠ 沒有 ${GOOGLE_SERVICES_REL}：這次建出的 App 不含推播（App 關著時收不到通知）。要發有推播的版本，先把這個檔放到建置機上再建。`)
/** 要不要強制使用正式上傳金鑰：帶 --upload，或環境變數 ASN_REQUIRE_UPLOAD_KEY=1（CI 的正式建置；不上傳也要擋） */
export const requireUploadKey = (argv, env) => argv.includes('--upload') || env?.ASN_REQUIRE_UPLOAD_KEY === '1'
/**
 * 上傳金鑰硬擋：required 時金鑰檔或密碼檔缺任何一個就回錯誤訊息（呼叫端必須中止、不得呼叫 keytool）；沒問題或不要求回 null。
 * 不要求時（演練、本機第一次建置）維持原行為：缺檔由腳本自己產生。
 */
export const uploadKeyProblem = ({ required, hasKeystore, hasPassFile, keyDir }) => {
  if (!required) return null
  const missing = [!hasKeystore && 'upload.jks', !hasPassFile && 'upload.jks.password'].filter(Boolean)
  return missing.length ? `金鑰資料夾 ${keyDir} 缺正式的 ${missing.join('、')}：這次要上傳／正式建置，絕不自己產新金鑰（跟 Play 登記的對不上）` : null
}
export const androidApkName = version => `ASN_${version}_android.apk`
export const androidApkUrl = version => `${UPDATE_BASE}${encodeURIComponent(androidApkName(version))}`

// 與 Tauri 的 Android versionCode 同一套算法（也與 src-tauri/src/android_update.rs 的 version_code_of 一致）：主 × 1,000,000 ＋ 次 × 1,000 ＋ 修訂
export function versionCodeOf(version) {
  const m = /^(\d{1,4})\.(\d{1,3})\.(\d{1,3})$/.exec(String(version))
  if (!m) throw new Error(`版本號格式不對：${version}`)
  return Number(m[1]) * 1_000_000 + Number(m[2]) * 1_000 + Number(m[3])
}

// 更新說明：參數優先，其次 CHANGELOG 最新一段，都沒有給預設句
export const androidNotes = ({ arg, changelog, version }) => String(arg ?? '').trim() || changelogFirstSection(changelog) || `ASN ${version} 更新`

// App 端（android_update.rs 的 parse_manifest）會嚴格檢查這份：sha256 要 64 位小寫十六進位、版本碼要與版本號一致
export function buildAndroidJson({ version, notes, sha256, bytes }) {
  if (!/^[0-9a-f]{64}$/.test(String(sha256))) throw new Error('sha256 格式不對（要 64 位小寫十六進位）')
  if (!Number.isInteger(bytes) || bytes <= 0) throw new Error('APK 大小不對')
  return { version, versionCode: versionCodeOf(version), url: androidApkUrl(version), sha256, notes: String(notes ?? '').trim(), bytes }
}

export const parseAndroidArgs = argv => {
  const o = { notes: '', dryRun: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') o.dryRun = true
    else if (a === '--notes') { o.notes = argv[++i] ?? ''; if (!o.notes) throw new Error('--notes 後面要接說明文字') }
    else if (a.startsWith('--notes=')) o.notes = a.slice(8)
    else throw new Error(`不認得的參數：${a}`)
  }
  return o
}
