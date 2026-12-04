// 發版腳本（release.mjs、release-android.mjs、release-play.mjs、release-ci.mjs）共用的「讀專案檔案」步驟（#2479 清債：原本各抄一份）。
// release-lib.mjs 只放不碰檔案的純邏輯，要讀檔的放這裡；這支沒有頂層動作，誰都能 import。
import fs from 'node:fs'
import path from 'node:path'
import { smokeGate } from '../relay/asn/test/smoke/smoke-gate.mjs'

// package.json 的版本號
export const readVersion = root => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version

// package.json 與 src-tauri/tauri.conf.json 的版本號要一致；不一致就呼叫 fail（呼叫端的中止函式），一致回版本號
export const consistentVersion = (root, fail) => {
  const version = readVersion(root)
  const conf = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'))
  if (conf.version !== version) fail(`package.json（${version}）與 tauri.conf.json（${conf.version}）版本不一致`)
  return version
}

// 官網放更新資訊的資料夾（relay/asn 往上兩層的 site/public/update）
export const siteUpdateDir = root => path.join(root, '..', '..', 'site', 'public', 'update')

export const changelogPath = root => path.join(root, 'CHANGELOG.md')
// CHANGELOG.md 全文；沒有這個檔回空字串
export const readChangelog = root => (fs.existsSync(changelogPath(root)) ? fs.readFileSync(changelogPath(root), 'utf8') : '')

// 打包前先過啟動冒煙測試；沒過就呼叫 fail。canSkip＝這支腳本收不收 --skip-smoke（影響提示文字）
export const requireSmokeGate = ({ root, skip, fail, canSkip = true }) => {
  if (!smokeGate({ root, skip }).ok) fail(`啟動冒煙測試沒過（用 npm run smoke:ui 重現${canSkip ? '；確定要略過可加 --skip-smoke' : ''}）`)
}
