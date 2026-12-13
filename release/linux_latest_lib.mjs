// Linux 版 latest.json 與首頁連結的合併邏輯（#2022 ③④）：本機腳本（linux_publish.mjs）與 CI（ci_linux_publish.mjs）共用同一份，不各抄一份。
// 只有純函式與常數，不碰網路、不碰檔案、不讀金鑰。發版腳本共用的 StepError、bad、trimmed 也放這裡。
import { SITE_BASE, SITE_UPDATE_OLD } from './github_release.mjs'

export { SITE_BASE }
export const LINUX_PLATFORM = 'linux-x86_64'
export const LATEST_PATH = 'site/public/update/latest.json'
export const INDEX_PATH = 'site/public/index.html'

export const linuxTag = version => `linux-v${version}`
export const appImageName = version => `ASN_${version}_amd64.AppImage`
export const debName = version => `ASN_${version}_amd64.deb`
// 無視窗橋（asn-bridge）與它的指令列（asn-cli）的發版檔名：版本與架構都在檔名裡；簽章附註的 file: 欄記著檔名，發版端驗簽時會比對，
// 無視窗版自己更新時也只認這一欄（app/src-tauri/src/shell/self_update.rs），所以簽完不准改名。
// 只附加到 GitHub Release，不進 latest.json 與首頁。asn-release-linux.yml 用同一組名字（守門測試對照）。
export const BRIDGE_ARCHS = ['x86_64', 'aarch64']
export const bridgeName = (version, arch) => `asn-bridge_${version}_linux_${arch}`
export const cliName = (version, arch) => `asn-cli_${version}_linux_${arch}`
export const headlessNames = version => [bridgeName, cliName].flatMap(name => BRIDGE_ARCHS.map(a => name(version, a)))
export const linuxUrl = (version, name) => `${SITE_BASE}/update/${encodeURIComponent(name)}`
export const linuxUrlOld = (version, name) => `${SITE_UPDATE_OLD}${encodeURIComponent(name)}`

// 兩邊的 catch 都用 instanceof StepError 分辨「預期內的白話錯誤」，所以一定要是同一個 class
export class StepError extends Error {}
export const bad = msg => { throw new StepError(msg) }
// 外部指令的輸出去頭尾空白（空值當空字串）；發版腳本共用
export const trimmed = s => String(s ?? '').trim()

/** latest.json：既有內容原樣保留，只新增 platforms["linux-x86_64"]；版本不對、沒有電腦版項、已有 Linux 項都擋 */
export function mergeLinuxLatest({ latestText, version, signature, url, allowSame = false, precheck = false }) {
  let old
  try { old = JSON.parse(latestText) } catch { bad('官網 latest.json 不是合法的 JSON') }
  if (old?.version !== version) bad(`官網 latest.json 的版本是 ${old?.version}，不是 ${version}：Linux 版要接在同版的電腦版之後，請先發電腦版`)
  if (!old.platforms?.['windows-x86_64']) bad('官網 latest.json 沒有 windows-x86_64 項：先發電腦版')
  const sig = String(signature ?? '').trim()
  const have = old.platforms[LINUX_PLATFORM]
  if (have && !precheck) {
    if (!allowSame || String(have.signature ?? '').trim() !== sig || have.url !== url) bad(`官網 latest.json 已經有 ${LINUX_PLATFORM} 項：不覆蓋，請人工確認`)
    return { latest: old, text: latestText }
  }
  if (!sig) bad('簽章是空的')
  const next = { ...old, platforms: { ...old.platforms, [LINUX_PLATFORM]: { signature: sig, url } } }
  return { latest: next, text: `${JSON.stringify(next, null, 2)}\n` }
}

const LINUX_HREF_RE = /href="[^"]*\/update\/ASN_\d+\.\d+\.\d+_amd64\.(?:AppImage|deb)"/g
/** 首頁：下載區（id="download"）的「下載 Windows 版」按鈕後面加一行 Linux 連結；已有舊版 Linux 連結（第二次 Linux 發版起）就只把那兩個連結換成這一版，其餘原樣 */
export function patchLinuxLinks(html, version) {
  const app = linuxUrl(version, appImageName(version)), deb = linuxUrl(version, debName(version))
  const have = [...html.matchAll(LINUX_HREF_RE)].map(m => m[0])
  if (have.length) {
    // 已有舊版連結：AppImage 與 deb 各一個才換，缺一或重複就停（不猜）
    if (have.filter(h => h.endsWith('.AppImage"')).length !== 1 || have.filter(h => h.endsWith('.deb"')).length !== 1 || have.length !== 2) bad('首頁的 Linux 下載連結不是 AppImage 與 deb 各一個：不自動換，請人工確認')
    return html.replace(LINUX_HREF_RE, h => (h.endsWith('.AppImage"') ? `href="${app}"` : `href="${deb}"`))
  }
  const sec = html.indexOf('<section id="download">')
  if (sec < 0) bad('index.html 裡找不到下載區（<section id="download">），不知道要加在哪裡')
  const mark = '下載 Windows 版</a>'
  const at = html.indexOf(mark, sec)
  if (at < 0) bad('index.html 下載區裡找不到「下載 Windows 版」按鈕，不知道要加在哪裡')
  const end = at + mark.length
  const line = `\n        <p>Linux（64 位元）：<a href="${app}">下載 AppImage</a>、<a href="${deb}">下載 deb</a></p>`
  return html.slice(0, end) + line + html.slice(end)
}

/** 電腦版重跑、而同一版的 Linux 已經發出去（#2805）：把 mainText（main 上目前的 latest.json）裡的 Linux 項帶進電腦版新產的兩個檔。
 *  版號不同就不帶（#1964：latest.json 只有一個 version，留舊項會讓 Linux 端看到新版、裝到舊檔、無限更新）。回 { kept, latestText, indexText } */
export function keepSameVersionLinux({ version, latestText, indexText, mainText }) {
  const main = JSON.parse(mainText)
  const entry = main?.version === version ? main.platforms?.[LINUX_PLATFORM] : null
  if (!entry) return { kept: false, latestText, indexText }
  if (entry.url !== linuxUrl(version, appImageName(version)) && entry.url !== linuxUrlOld(version, appImageName(version))) bad(`main 上的 ${LINUX_PLATFORM} 項下載網址不是這一版的 AppImage：不照抄也不拿掉，請人工確認`)
  const { text } = mergeLinuxLatest({ latestText, version, signature: entry.signature, url: linuxUrl(version, appImageName(version)) })
  return { kept: true, latestText: text, indexText: patchLinuxLinks(indexText, version) }
}
