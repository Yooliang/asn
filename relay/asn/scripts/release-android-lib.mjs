// 安卓發版（release-android.mjs 自行安裝版、release-play.mjs Play 版）用到的共用邏輯：APK 檔名、網址、android.json、versionCode、建置環境。不碰金鑰；除了 androidBuildEnv 讀 SDK 資料夾，不碰檔案系統。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { UPDATE_BASE, changelogFirstSection, parseReleaseFlags } from './release-lib.mjs'

export const ANDROID_JSON = 'android.json'

// 安卓建置的環境（release-android.mjs、release-play.mjs 共用）：找 Android SDK、確認有 JAVA_HOME、組出建置用的環境變數（含 NDK_HOME）；回傳 { sdk, env }。
// 沒設 JAVA_HOME 就呼叫 fail 中止（fail 訊息兩邊不同，由各腳本傳）。
// sideload＝自行安裝版：帶 ORG_GRADLE_PROJECT_asnDist=sideload（外殼才有安裝權限與安裝程式碼）；Play 版不帶，連繼承來的同名變數也拿掉。
// ASN_SHIPPING_BUILD=1：build.rs 看到它又帶了 test-hooks feature 就在編譯期失敗（#2163 PR-3b）
export const androidBuildEnv = ({ fail, sideload = false }) => {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Android', 'Sdk')
  if (!process.env.JAVA_HOME) fail('沒有設 JAVA_HOME（Android Studio 的 jbr 資料夾）')
  const ndkDir = path.join(sdk, 'ndk')
  const env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ASN_SHIPPING_BUILD: '1' }
  if (sideload) env.ORG_GRADLE_PROJECT_asnDist = 'sideload'
  else delete env.ORG_GRADLE_PROJECT_asnDist
  if (!env.NDK_HOME && fs.existsSync(ndkDir)) env.NDK_HOME = path.join(ndkDir, fs.readdirSync(ndkDir).sort().at(-1))
  return { sdk, env }
}

/** google-services.json 相對於 relay/asn 的位置（建置機才有，不進 repo） */
export const GOOGLE_SERVICES_REL = 'src-tauri/gen/android/app/google-services.json'
/**
 * 發版前後要不要警告「這次沒有推播」：沒有 google-services.json 時 Gradle 會跳過 Firebase，App 照樣建得出來但收不到推播。
 * exists＝那個檔在不在。回警告文字，有檔就回 null。
 */
export const pushConfigWarning = exists => (exists ? null
  : `⚠ 沒有 ${GOOGLE_SERVICES_REL}：這次建出的 App 不含推播（App 關著時收不到通知）。要發有推播的版本，先把這個檔放到建置機上再建。`)
/**
 * 發版腳本用：建置前先量一次 google-services.json 在不在，回一個「印警告」的函式（沒有檔才印）；
 * 建置前後各呼叫一次，免得在不知情時發出沒有推播的版本（release-android、release-play 共用）
 */
export const makePushWarner = root => {
  const warning = pushConfigWarning(fs.existsSync(path.join(root, GOOGLE_SERVICES_REL)))
  return () => { if (warning) console.warn(warning) }
}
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

// 與 Tauri 的 Android versionCode 同一套算法（也與 src-tauri/src/android/android_update.rs 的 version_code_of 一致）：主 × 1,000,000 ＋ 次 × 1,000 ＋ 修訂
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

export const parseAndroidArgs = argv => parseReleaseFlags(argv, ['--dry-run', '--notes'])
