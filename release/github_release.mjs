// 發一版電腦版安裝檔到 GitHub Release（#1585）：官網不再放安裝檔（Firebase 免費方案不准再上傳新的 .exe），
// latest.json 與首頁寫官網路徑 https://myasn.app/update/ASN_<版本>_x64-setup.exe，由 site/firebase.json 302 轉到這裡；舊網域 asnmessenger.web.app 的同路徑照樣轉（雙網域並存，舊版 App 寫死舊網域讀 latest.json）。
// 順序（任何一步失敗就停，不寫也不部署 latest.json）：
//   1. 建草稿 Release v<版本>（指向目前的 commit，這個 commit 要已經推上 GitHub）
//   2. 上傳安裝檔與 .sig（不覆蓋：同名已存在且大小不同就停）
//   3. 用這台電腦的 gh 登入把草稿裡的檔下載回來比對 sha256（草稿不公開，匿名下載不到）
//   4. 轉正式、設成 Latest
//   5. 不登入、匿名從公開網址下載比對 sha256；不一致就退回草稿並報錯
// 用法（repo 根目錄，發版腳本產完檔、提交並推上去之後）：
//   node release/github_release.mjs --version 0.2.26 --exe <安裝檔> --sig <.sig> [--notes-file <更新說明>] [--target <40 位 commit>]
// --target（#2022 ②-2，CI 用）：直接指定 tag 要掛的 commit（CI 上是觸發的 github.sha，標籤本身就在 GitHub 上），
//   不再用本機的 git 判斷「目前的 commit 有沒有推上去」（CI 的淺層 checkout 沒有遠端分支可查）。沒給就照舊：取 HEAD，並要求已推上 GitHub。
// 不讀也不印任何權杖：gh 用這台電腦現有的登入。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { isMainScript } from '../build/lib/root.mjs'

export const REPO = 'Yooliang/asn'
export const SITE_BASE = 'https://myasn.app'
export const SITE_UPDATE = `${SITE_BASE}/update/`
export const tagOf = v => `v${v}`
export const githubUrl = (v, name) => `https://github.com/${REPO}/releases/download/${tagOf(v)}/${encodeURIComponent(name)}`
export const installerFiles = v => [`ASN_${v}_x64-setup.exe`, `ASN_${v}_x64-setup.exe.sig`]
export const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')

// 官網 update/ 底下的安裝檔路徑 → GitHub Release 的網址（跟 site/firebase.json 的轉址規則同一套；認不得的回 null）
// 檔名：ASN_<版本>_x64-setup.exe、ASN_<版本>_x64-setup.exe.sig、ASN_<版本>_android.apk、
//       Linux：ASN_<版本>_amd64.AppImage、ASN_<版本>_amd64.AppImage.sig、ASN_<版本>_amd64.deb
export const INSTALLER_FILE_RE = /^ASN_(\d+\.\d+\.\d+)_(?:x64-setup\.exe(?:\.sig)?|android\.apk|amd64\.(?:AppImage(?:\.sig)?|deb))$/
export const SITE_UPDATE_OLD = 'https://asnmessenger.web.app/update/'
export function githubUrlForSite(url) {
  const prefix = typeof url === 'string' ? [SITE_UPDATE, SITE_UPDATE_OLD].find(p => url.startsWith(p)) : null
  if (!prefix) return null
  const name = decodeURIComponent(url.slice(prefix.length))
  const m = INSTALLER_FILE_RE.exec(name)
  return m ? githubUrl(m[1], name) : null
}

/** GitHub 上這一版的現況：沒有回 null；有就回 { draft, assets: Map(檔名 → 大小) } */
export function releaseState(gh, version) {
  let out
  try { out = gh(['release', 'view', tagOf(version), '--repo', REPO, '--json', 'tagName,isDraft,assets']) } catch (e) {
    if (/release not found/i.test(String(e?.message ?? e))) return null
    throw e
  }
  const j = JSON.parse(out)
  return { draft: j.isDraft === true, assets: new Map((j.assets ?? []).map(a => [a.name, a.size])) }
}

/**
 * 附加檔案到「已存在」的 v<版本> Release（Linux 版用：電腦版已發好、Release 已公開是預期狀態）。
 * 不建 Release、不轉正式、不改 Latest；同名檔已存在就停（不覆蓋）；上傳後下載回來比對 sha256
 * （匿名下載）。草稿 Release 一律停：附加後官網連結會指到草稿、匿名 404。驗證不一致只報錯，不自動刪檔（刪除要人工確認）。
 */
export async function attachToRelease({ version, files, gh, ghDownload, ghUpload, fetchFn = fetch, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-gh-attach-')), log = () => {}, downloadIdleTimeoutMs }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本號格式不對：${version}`)
  const tag = tagOf(version)
  const want = files.map(f => { const buf = fs.readFileSync(f.file); return { name: f.name, size: buf.length, sha256: sha256(buf), file: f.file } })
  const st = releaseState(gh, version)
  if (!st) throw new Error(`${tag} 的 Release 不存在：Linux 版只附加到已發的電腦版 Release，請先發電腦版`)
  if (st.draft) throw new Error(`${tag} 還是草稿：不附加（官網連結會指到草稿、匿名下載 404），請先確認電腦版已公開`)
  for (const w of want) {
    if (!st.assets.has(w.name)) continue
    if (st.assets.get(w.name) !== w.size || sha256(await download(fetchFn, githubUrl(version, w.name), { log, idleTimeoutMs: downloadIdleTimeoutMs })) !== w.sha256) throw new Error(`${tag} 上已經有 ${w.name}，內容跟這次的不一樣：不覆蓋，請人工確認`)
    log(`${tag} 上已經有 ${w.name}，內容一致，不再上傳`)
  }
  for (const w of want) if (!st.assets.has(w.name)) { await (ghUpload ?? defaultGhUpload(gh))(tag, w); log(`已附加 ${w.name}（${w.size} 位元組）`) }
  for (const w of want) {
    const got = await download(fetchFn, githubUrl(version, w.name), { log, idleTimeoutMs: downloadIdleTimeoutMs })
    if (sha256(got) !== w.sha256) throw new Error(`${tag} 上附加的 ${w.name} 下載回來的 sha256 跟本機的不一樣：檔已上傳、沒有自動刪除，請人工處理，不要部署官網`)
  }
  log(`${tag} 附加完成並下載比對一致：${want.map(w => w.name).join('、')}`)
  return { attached: want.map(w => w.name) }
}

export async function reuseReleaseSig({ gh, fetchFn = fetch, version, name, log = () => {} }) {
  let st
  try { st = releaseState(gh, version) } catch (e) {
    log(`查 ${tagOf(version)} 的 Release 狀態失敗：${e?.message ?? e}`)
    throw new Error(`查不到 ${tagOf(version)} 的 Release 狀態：不確定有沒有公開的 ${name}，不重簽，請稍後重跑`)
  }
  if (!st || st.draft || !st.assets.has(name)) return null
  let text
  try { text = (await download(fetchFn, githubUrl(version, name), { log })).toString('utf8') } catch (e) { throw new Error(`${tagOf(version)} 已公開且有 ${name}，但下載失敗（${e?.message ?? e}）：不重簽，請稍後重跑`) }
  if (!text.trim()) throw new Error(`${tagOf(version)} 上的 ${name} 是空的：不重簽，請人工確認`)
  log(`${tagOf(version)} 已公開：沿用 Release 上的 ${name}，不重簽`)
  return text
}

export const DOWNLOAD_IDLE_TIMEOUT_MS = 60000
export async function download(fetchFn, url, { idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS, log = () => {} } = {}) {
  const ac = new AbortController()
  let timer, timedOut = false
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort() }, idleTimeoutMs) }
  arm()
  try {
    const res = await fetchFn(url, { headers: { 'accept-encoding': 'identity' }, signal: ac.signal })
    arm()
    if (!res.ok) { await res.body?.cancel?.(); throw new Error(`下載失敗（HTTP ${res.status}）：${url}`) }
    if (!res.body) return Buffer.from(await res.arrayBuffer())
    const chunks = []
    for await (const chunk of res.body) { chunks.push(Buffer.from(chunk)); arm() }
    return Buffer.concat(chunks)
  } catch (e) {
    if (!timedOut) throw e
    const err = new Error(`下載逾時中止（連續 ${Math.round(idleTimeoutMs / 1000)} 秒沒有收到資料）：${url}`)
    log(err.message)
    throw err
  } finally { clearTimeout(timer) }
}

/**
 * 發一版。files＝[{ name, file }]（本機檔案）；target＝要掛 tag 的 commit（完整 40 位，要已推上 GitHub）。
 * gh(args) 跑 gh 指令回傳標準輸出（測試用假的）；ghDownload(version, name, dir) 用 gh 登入把草稿的檔下載到 dir。
 * 已經是正式版、檔案都在而且一致：什麼都不做（可以重跑）。
 */
export async function publishRelease({ version, files, notes = '', target, gh, ghDownload, ghUpload, fetchFn = fetch, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-gh-release-')), log = () => {}, downloadIdleTimeoutMs }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本號格式不對：${version}`)
  if (!/^[0-9a-f]{40}$/.test(target ?? '')) throw new Error('commit 要是完整的 40 位')
  const want = files.map(f => { const buf = fs.readFileSync(f.file); return { name: f.name, size: buf.length, sha256: sha256(buf), file: f.file } })
  const tag = tagOf(version)
  let st = releaseState(gh, version)
  if (st && !st.draft) {
    // 已經是正式版：檔案都在、匿名下載一致就當作做過了；缺檔或不一致就停（正式版不再動）
    for (const w of want) {
      if (st.assets.get(w.name) !== w.size) throw new Error(`${tag} 已經是正式版，但 ${w.name} ${st.assets.has(w.name) ? '大小不一樣' : '不在上面'}：不動正式版，請人工確認`)
      const buf = await download(fetchFn, githubUrl(version, w.name), { log, idleTimeoutMs: downloadIdleTimeoutMs })
      if (sha256(buf) !== w.sha256) throw new Error(`${tag} 已經是正式版，但 ${w.name} 內容跟這次的不一樣：不動正式版，請人工確認`)
    }
    log(`${tag} 已經是正式版、檔案一致，不用再做`)
    return { created: false, published: false }
  }
  if (!st) {
    const nf = path.join(tmp, `notes-${version}.md`)
    fs.writeFileSync(nf, notes || `ASN ${version}`)
    gh(['release', 'create', tag, '--repo', REPO, '--draft', '--target', target, '--title', `ASN ${version}`, '--notes-file', nf])
    log(`建好草稿 ${tag}`)
    st = { draft: true, assets: new Map() }
  }
  for (const w of want) {
    const size = st.assets.get(w.name)
    if (size === undefined) { await (ghUpload ?? defaultGhUpload(gh))(tag, w); log(`已上傳 ${w.name}（${w.size} 位元組）`) }
    else if (size !== w.size) throw new Error(`草稿 ${tag} 上已經有 ${w.name}，大小 ${size} 跟這次的 ${w.size} 不一樣：不覆蓋，請人工確認`)
  }
  // 草稿不公開：用 gh 登入下載回來比對
  for (const w of want) {
    const dir = fs.mkdtempSync(path.join(tmp, 'dl-'))
    await ghDownload(version, w.name, dir, { idleTimeoutMs: downloadIdleTimeoutMs, log })
    const buf = fs.readFileSync(path.join(dir, w.name))
    if (sha256(buf) !== w.sha256) throw new Error(`草稿 ${tag} 的 ${w.name} 下載回來的 sha256 跟本機的不一樣：不轉正式`)
  }
  gh(['release', 'edit', tag, '--repo', REPO, '--draft=false', '--latest'])
  log(`${tag} 轉成正式版、設為 Latest`)
  // 公開以後匿名下載再比一次；不一致就退回草稿（latest.json 還沒部署，使用者不受影響）
  for (const w of want) {
    let ok = false, why = ''
    try { ok = sha256(await download(fetchFn, githubUrl(version, w.name), { log, idleTimeoutMs: downloadIdleTimeoutMs })) === w.sha256; if (!ok) why = 'sha256 不一樣' } catch (e) { why = e.message }
    if (!ok) {
      const first = `${tag} 公開後匿名下載 ${w.name} 不對（${why}）`
      // 退回草稿也失敗時，兩個錯都要報（原本的不能被蓋掉）
      try { gh(['release', 'edit', tag, '--repo', REPO, '--draft=true']) } catch (e) { throw new Error(`${first}；而且退回草稿也失敗（${e?.message ?? e}）：${tag} 現在還是正式版，請人工退回草稿，不要部署官網`) }
      throw new Error(`${first}：已退回草稿，不要部署官網`)
    }
  }
  log(`${tag} 匿名下載比對一致：${want.map(w => w.name).join('、')}`)
  return { created: true, published: true }
}

/** 真的跑一次 gh，回標準輸出；失敗丟的錯只取 gh 印的錯誤（沒有就取指令列），不含 input。input 走標準輸入（寫 secret 用） */
export const realGh = (args, { input, cwd } = {}) => {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', input, cwd, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  } catch (e) { throw new Error(String(e.stderr || e.message)) }
}
export function realGhDownload(version, name, dir, { idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS, log = () => {}, spawnFn = spawn, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn('gh', ['release', 'download', tagOf(version), '--repo', REPO, '--pattern', name, '--dir', dir], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = '', settled = false, seen = 0, idleSince = Date.now()
    const sizeNow = () => { try { return fs.readdirSync(dir).reduce((n, f) => { try { return n + fs.statSync(path.join(dir, f)).size } catch { return n } }, 0) } catch { return 0 } }
    const finish = (fn, value) => { if (settled) return; settled = true; clearInterval(timer); fn(value) }
    const timer = setInterval(() => {
      const size = sizeNow()
      if (size > seen) { seen = size; idleSince = Date.now(); return }
      if (Date.now() - idleSince < idleTimeoutMs) return
      try { child.kill() } catch {}
      const err = new Error(`下載逾時中止（草稿 ${tagOf(version)} 的 ${name} 連續 ${Math.round(idleTimeoutMs / 1000)} 秒沒有收到資料）：不轉正式`)
      log(err.message)
      finish(reject, err)
    }, Math.min(1000, Math.max(10, Math.floor(idleTimeoutMs / 4))))
    child.stderr?.on('data', d => { stderr += d })
    child.stdout?.on('data', () => {})
    child.on('error', e => finish(reject, e))
    child.on('close', code => code === 0 ? finish(resolve) : finish(reject, new Error(stderr.trim() || `gh release download 失敗（結束碼 ${code}）`)))
  })
}

const defaultGhUpload = gh => (tag, w) => gh(['release', 'upload', tag, w.file, '--repo', REPO])
export const UPLOAD_BASE_TIMEOUT_MS = 120000
export const UPLOAD_MIN_BYTES_PER_SEC = 64 * 1024
export const uploadTimeoutMs = size => UPLOAD_BASE_TIMEOUT_MS + Math.ceil(Math.max(0, size ?? 0) / UPLOAD_MIN_BYTES_PER_SEC) * 1000
export function realGhUpload(tag, file, { size, timeoutMs, log = () => {}, spawnFn = spawn, cwd } = {}) {
  const limit = timeoutMs ?? uploadTimeoutMs(size ?? fs.statSync(file).size)
  return new Promise((resolve, reject) => {
    const child = spawnFn('gh', ['release', 'upload', tag, file, '--repo', REPO], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = '', settled = false
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value) }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      const err = new Error(`上傳逾時中止（${path.basename(file)} 在 ${Math.round(limit / 1000)} 秒內沒傳完）：明確失敗，不繼續發版`)
      log(err.message)
      finish(reject, err)
    }, limit)
    child.stderr?.on('data', d => { stderr += d })
    child.stdout?.on('data', () => {})
    child.on('error', e => finish(reject, e))
    child.on('close', code => code === 0 ? finish(resolve) : finish(reject, new Error(stderr.trim() || `gh release upload 失敗（結束碼 ${code}）`)))
  })
}
export function realGhDownloadArtifact(id, dest, { idleTimeoutMs = DOWNLOAD_IDLE_TIMEOUT_MS, log = () => {}, spawnFn = spawn, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn('gh', ['api', `repos/${REPO}/actions/artifacts/${id}/zip`], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []
    let stderr = '', settled = false, timer
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value) }
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        try { child.kill() } catch {}
        const err = new Error(`下載逾時中止（CI 產物 ${id} 連續 ${Math.round(idleTimeoutMs / 1000)} 秒沒有收到資料）：明確失敗，不繼續發版`)
        log(err.message)
        finish(reject, err)
      }, idleTimeoutMs)
    }
    arm()
    child.stdout?.on('data', d => { chunks.push(Buffer.from(d)); arm() })
    child.stderr?.on('data', d => { stderr += d })
    child.on('error', e => finish(reject, e))
    child.on('close', code => {
      if (code !== 0) return finish(reject, new Error(stderr.trim() || `gh 下載 CI 產物失敗（結束碼 ${code}）`))
      try { fs.writeFileSync(dest, Buffer.concat(chunks)) } catch (e) { return finish(reject, e) }
      finish(resolve)
    })
  })
}

if (isMainScript(import.meta.url)) {
  const a = process.argv.slice(2)
  const opt = {}
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--version') opt.version = a[++i]
    else if (a[i] === '--exe') opt.exe = a[++i]
    else if (a[i] === '--sig') opt.sig = a[++i]
    else if (a[i] === '--notes-file') opt.notes = fs.readFileSync(a[++i], 'utf8')
    else if (a[i] === '--target') opt.target = a[++i]
    else { console.error(`不認得的參數：${a[i]}`); process.exit(2) }
  }
  try {
    if (!opt.version || !opt.exe || !opt.sig) throw new Error('要給 --version、--exe、--sig')
    const [exeName, sigName] = installerFiles(opt.version)
    if (path.basename(opt.exe) !== exeName || path.basename(opt.sig) !== sigName) throw new Error(`檔名要是 ${exeName} 與 ${sigName}`)
    let target = opt.target
    if (target === undefined) {
      target = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      // tag 要掛在 GitHub 上找得到的 commit：目前的 commit 一定要已經推上去
      if (!execFileSync('git', ['branch', '-r', '--contains', target], { encoding: 'utf8' }).trim()) throw new Error(`目前的 commit ${target.slice(0, 8)} 還沒推上 GitHub：先提交並推上去再發`)
    } else if (!/^[0-9a-f]{40}$/.test(target)) throw new Error('--target 要是完整的 40 位 commit')
    await publishRelease({ version: opt.version, files: [{ name: exeName, file: opt.exe }, { name: sigName, file: opt.sig }], notes: opt.notes, target, gh: realGh, ghDownload: realGhDownload, ghUpload: (tag, w) => realGhUpload(tag, w.file, { size: w.size, log: m => console.log(m) }), log: m => console.log(m) })
    console.log(`完成：${githubUrl(opt.version, exeName)}。接著才部署官網（latest.json 與首頁）。`)
  } catch (e) { console.error(`發到 GitHub 中止：${e.message}`); process.exit(1) }
}
