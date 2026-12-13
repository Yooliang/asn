// CI 發版（#2022 2022-5）：Linux 版把官網檔推回 main。重用 ci_site_push.mjs 的參數、git、重試與版本不退檢查，只換「怎麼改檔」：
// 每一輪都在 main 最新內容上重做，不整檔覆蓋（否則電腦版同版重跑改了 windows 項，就會被這邊的舊內容洗掉）。
//   latest.json：main 的 version 必須恰等於這次版本、必須已有 windows 項（沒有就說「請先發電腦版」）；只放入 artifact 的 linux-x86_64 項，其餘原樣。
//   main 已有相同的 linux 項＝重跑，內容不變（run 回 pushed:false，不推空提交）；已有不同的 linux 項就停，不覆蓋。
//   index.html：在 main 的版本上重做 patchLinuxLinks（可重複套用）。
// 用法：node release/ci_linux_site_push.mjs --version <版本> --files <放 latest.json 與 index.html 的資料夾>；token 只從環境變數 GH_TOKEN 進來。
import { isMainScript } from '../build/lib/root.mjs'
import { parseArgs, realGit, run, SITE_FILES } from './ci_site_push.mjs'
import { bad, patchLinuxLinks, LINUX_PLATFORM, linuxUrl, linuxUrlOld, appImageName } from './linux_latest_lib.mjs'

const parse = (text, what) => { try { return JSON.parse(text) } catch { return bad(`${what} 不是合法的 JSON`) } }

/** 回 transform(檔名, artifact 內容, readFile)；readFile 讀到的是這一輪 reset 後的 main 內容 */
export const linuxTransform = version => (file, srcText, readFile) => {
  if (file === SITE_FILES[1]) return patchLinuxLinks(readFile(file).replace(/\r\n/g, '\n'), version)
  let mainText
  try { mainText = readFile(file) } catch { bad('main 上沒有 latest.json：請先發電腦版') }
  const main = parse(mainText, 'main 上的 latest.json')
  if (main?.version !== version) bad(`main 上的 latest.json 版本是 ${main?.version}，不是這次的 ${version}：Linux 版要接在同版的電腦版之後，請先發電腦版`)
  if (!main.platforms?.['windows-x86_64']) bad('main 上的 latest.json 沒有 windows-x86_64 項：請先發電腦版')
  const art = parse(srcText, 'artifact 的 latest.json').platforms?.[LINUX_PLATFORM]
  if (!art) bad(`artifact 的 latest.json 沒有 ${LINUX_PLATFORM} 項`)
  const wantUrl = linuxUrl(version, appImageName(version)), sig = String(art.signature ?? '').trim()
  if (art.url !== wantUrl && art.url !== linuxUrlOld(version, appImageName(version))) bad(`artifact 的 ${LINUX_PLATFORM} 項下載網址不對：期望 ${wantUrl.slice(0, 80)}，實際 ${String(art.url).slice(0, 80)}`)
  if (!sig) bad(`artifact 的 ${LINUX_PLATFORM} 項簽章是空的：期望非空白字串，實際 ${JSON.stringify(art.signature ?? null).slice(0, 80)}`)
  const mine = { signature: sig, url: wantUrl }
  const have = main.platforms[LINUX_PLATFORM]
  if (have) {
    if (have.signature === mine.signature && (have.url === mine.url || have.url === linuxUrlOld(version, appImageName(version)))) return mainText
    bad(`main 上的 latest.json 已有不同的 ${LINUX_PLATFORM} 項：不覆蓋，請人工確認`)
  }
  return `${JSON.stringify({ ...main, platforms: { ...main.platforms, [LINUX_PLATFORM]: mine } }, null, 2)}\n`
}

if (isMainScript(import.meta.url)) {
  try {
    const token = process.env.GH_TOKEN
    if (!token) throw new Error('沒有 GH_TOKEN')
    const o = parseArgs(process.argv.slice(2))
    await run(o, { git: realGit({ token }), log: m => console.log(m), transform: linuxTransform(o.version) })
  } catch (e) { console.error(`推 Linux 官網檔中止：${e.message}`); process.exit(1) }
}
