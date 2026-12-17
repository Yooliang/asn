import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { skillVersionInfo } from '../../../site_official/make-skill-version.mjs'

export const BASE = 'https://site.test'
export const OLD_BASE = 'https://old.test'
export const CONFIG = 'export const RELAY_URL = "https://relay.test"\nexport const ANON_KEY = "public-test-key"\n'
const REAL = 'https://myasn.app/update/'
export const sha = buf => crypto.createHash('sha256').update(buf).digest('hex')

export const EXE_NAME = 'ASN_0.2.45_x64-setup.exe'
export const APP_NAME = 'ASN_0.2.45_amd64.AppImage'
export const EXE = `${REAL}${EXE_NAME}`
export const DEB = `${REAL}ASN_0.2.45_amd64.deb`
/** 線上（官網路徑轉到 GitHub 之後）拿到的安裝檔內容；預設與 Release 記載的一致 */
export const FILES = { [EXE_NAME]: Buffer.from('fake-exe-bytes-0123456789'), [APP_NAME]: Buffer.from('fake-appimage-bytes-abcdefghij') }
export const SIGS = { [EXE_NAME]: 's', [APP_NAME]: 'sig-linux' }

/** repo 的 latest.json：電腦版一個平台；latestBoth 多一個 Linux */
export const latest = { version: '0.2.45', notes: 'n', platforms: { 'windows-x86_64': { signature: 's', url: EXE } } }
export const latestBoth = { ...latest, platforms: { ...latest.platforms, 'linux-x86_64': { signature: 'sig-linux', url: `${REAL}${APP_NAME}` } } }
export const home = `<a href="/#download">x</a><a href="${EXE}">a</a><a href="${EXE}">b</a><a href="${DEB}">c</a>`

export const SKILL_MD = '---\nversion: 3\n---\n內容\n'
export const SKILL = skillVersionInfo(SKILL_MD)

/** GitHub Release API 的回應本文：每個檔的大小與雜湊依內容現算（digest 可改寫成別的值） */
export const releaseBody = (files = FILES, digestOf = buf => `sha256:${sha(buf)}`) => JSON.stringify({ tag_name: 'v0.2.45', assets: Object.entries(files).map(([name, buf]) => ({ name, size: buf.length, digest: digestOf(buf) })) })

/** 一個檔分兩段送出；failAfterFirst＝送完第一段就斷線 */
export const streamOf = (buf, failAfterFirst = false) => Readable.from((async function* () {
  const half = Math.ceil(buf.length / 2)
  yield buf.subarray(0, half)
  if (failAfterFirst) throw new Error('connection reset')
  yield buf.subarray(half)
})())

/**
 * state 可改的欄位：latest、home、installerStatus(url)（首頁連結的 HEAD 狀態）、files、sigs（線上的安裝檔與 .sig）、
 * streamFail（這個檔名下載到一半斷線）、releaseFiles、releaseJson、releaseStatus、releaseHeaders（GitHub Release API）、
 * skillVersion、skillMd（設 null＝線上沒有這個檔）、config、oldConfig（BASE 與 OLD_BASE 的 /link/config.mjs，設 null＝線上沒有）。state 在重試之間可以被改；calls 記錄每次請求。
 */
export const mk = (state = {}) => {
  const calls = []
  const reply = (status, body = '', extra = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: k => extra.headers?.[k] ?? null }, text: async () => body, body: extra.stream ?? null })
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, headers: opts.headers, signal: opts.signal })
    const u = new URL(url)
    if (u.host === 'api.github.com') {
      if (state.releaseStatus) return reply(state.releaseStatus, '{}', { headers: state.releaseHeaders })
      return reply(200, state.releaseJson ?? releaseBody(state.releaseFiles ?? FILES))
    }
    if (u.pathname === '/link/config.mjs' && (u.host === 'site.test' || u.host === 'old.test')) {
      const text = u.host === 'site.test' ? state.config : state.oldConfig
      return text === null ? reply(404) : reply(200, text ?? CONFIG)
    }
    if (u.host === 'site.test') {
      if (u.pathname === '/update/latest.json') return reply(200, JSON.stringify(state.latest ?? latest))
      if (u.pathname === '/') return reply(200, state.home ?? home)
      if (u.pathname === '/skill/version.json') return state.skillVersion === null ? reply(404) : reply(200, JSON.stringify(state.skillVersion ?? SKILL))
      if (u.pathname === '/skill/asn-cloud-agent.md') return state.skillMd === null ? reply(404) : reply(200, state.skillMd ?? SKILL_MD)
      const m = /^\/update\/(ASN_[^/]+?)(\.sig)?$/.exec(u.pathname)
      if (m) {
        const installerFile = decodeURIComponent(m[1])
        const sig = (state.sigs ?? SIGS)[installerFile]
        const file = (state.files ?? FILES)[installerFile]
        if (m[2]) return sig === undefined ? reply(404) : reply(200, sig)
        return file === undefined ? reply(404) : reply(200, '', { stream: streamOf(file, state.streamFail === installerFile) })
      }
    }
    if (u.pathname.startsWith('/update/ASN_')) return reply(state.installerStatus?.(url) ?? 200)
    return reply(404)
  }
  return { fetchFn, calls }
}
