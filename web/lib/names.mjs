// 網頁預覽版的通用檢查：畫面原始碼與冒煙假資料會原樣放上公開網站，輸出裡不可以有本機路徑、信箱、內網位址、站外網址。
// 這裡只放「不認人」的通用規則；像真的人名、設備名、專案名這類只有本機才知道的，放在本機私有換名表（web/lib/names.local.mjs，不進版控，載入見 local-names.mjs）。
//
// 建置順序：先把站外網址一律換成 https://example.com，再套本機換名表，最後整個輸出掃一遍，掃到就丟錯、不留 dist。
// FORBIDDEN 與換名刻意分開：少了任何一條替換，掃描照樣抓得到、建置失敗。

// 預留給文件與測試的網域、本機、XML 命名空間：這幾個主機的網址不算站外
const SAFE_HOSTS = String.raw`(?:[\w-]+\.)*example\.com|localhost|127\.0\.0\.1|www\.w3\.org`
// 唯一的例外：預覽用的假登入連結。「重新登入」的畫面只收官方登入網域的網址（畫面自己會驗，不是官方網域整筆不顯示），
// 假資料非用那個網域不可；所以只放行這一條固定路徑，同網域的其他網址照樣算站外。連結點下去一樣被擋（page-shim.mjs）
export const PREVIEW_LOGIN_LINK = 'https://claude.com/preview-login'
const PREVIEW_LOGIN_PATH = String.raw`claude\.com\/preview-login(?![\w-])`
// 網址到空白、引號、括號、反斜線、$ 或 { 為止（不吃進程式碼的結構，換完語法照舊）
const OFFSITE_URL_SOURCE = String.raw`https?:\/\/(?!(?:${SAFE_HOSTS})(?![\w-]|\.\w)|${PREVIEW_LOGIN_PATH})[^\s'"` + '`' + String.raw`<>(){}\[\]$\\,;|^]+`

export const OFFSITE_REPLACEMENT = 'https://example.com'
export const OFFSITE_URL = new RegExp(OFFSITE_URL_SOURCE, 'g')

export const GENERIC_FORBIDDEN = Object.freeze([
  // 磁碟路徑：只有示範用的 work、docs 兩個資料夾可以出現
  { label: '本機路徑', re: /(?<![A-Za-z])[A-Z]:(?:\\{1,2}|\/(?!\/))(?!(?:work|docs)(?![A-Za-z]))[A-Za-z][\w.-]+/ },
  { label: '本機路徑', re: /(?<![\w.])\/(?:home|Users)\/(?!(?:user|demo)\b)[A-Za-z][\w-]+/ },
  { label: '信箱', re: /[A-Za-z0-9._%+-]+@(?!example\.(?:com|org)\b)(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/ },
  // 私網：10.x、172.16–31.x、192.168.x、169.254.x，以及 127.0.0.1 以外的 127.x
  { label: '內網位址', re: /\b(?:(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}|127\.(?!0\.0\.1\b)\d{1,3}\.\d{1,3}\.\d{1,3})\b/ },
  { label: '站外網址', re: new RegExp(OFFSITE_URL_SOURCE) },
])

export const replaceOffsiteUrls = text => text.replace(OFFSITE_URL, OFFSITE_REPLACEMENT)

// renames＝本機換名表的 [[正規表示式, 取代字串], …]；沒有就只換站外網址
export const renameText = (text, renames = []) => renames.reduce((t, [re, to]) => t.replace(re, to), replaceOffsiteUrls(text))

// 回 [{ label, found, line }]：每一行、每一類各記第一個
export const findForbidden = (text, forbidden = GENERIC_FORBIDDEN) => text.split('\n').flatMap((row, i) => forbidden.flatMap(({ label, re }) => {
  const m = re.exec(row)
  return m ? [{ label, found: m[0], line: i + 1 }] : []
}))
