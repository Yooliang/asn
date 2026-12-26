import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import zlib from 'node:zlib'
import path from 'node:path'
import { webkitEnv } from './lib/webkit-env.mjs'
import { isMainScript } from './lib/root.mjs'
import { FAKE_KEY, startFakeRelay } from '../app/test/fake-relay.mjs'
import { settingMe } from '../app/test/smoke/smoke-me.mjs'
import { sleep } from '../app/test/smoke/lib/cdp-lib.mjs'
import { tmpDir } from '../app/test/helpers/tmp-dir.mjs'

const PARTNER = 'ci-mate'
const MARKER = 'ASN-CI-FAKE-CLAUDE-READY'
export const SETTINGS_CAT = 'window'
export const SECTION_TEXT = '電腦重開後自動接回夥伴'
const DRIVER = 'http://127.0.0.1:4444'

export const fakeClaudeScript = records => `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "2.1.200 (Claude Code)"
  exit 0
fi
case " $* " in
  *" -n ${PARTNER} "*) ;;
  *) exit 0 ;;
esac
[ -t 0 ] || exit 0
printf '%s\\n' "$$" >> '${records}/pids'
printf '%s\\n' "$*" >> '${records}/args'
echo '${MARKER}'
while :; do
  printf 'x' >> '${records}/beat'
  sleep 1
done
`

export const parentOf = stat => Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])

export const sessionOf = stat => Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[3])

export const inkRatio = png => {
  let width = 0, height = 0, channels = 0
  const parts = []
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    const size = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + size)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      channels = body[8] === 8 && body[12] === 0 ? { 2: 3, 6: 4 }[body[9]] ?? 0 : 0
    }
    if (type === 'IDAT') parts.push(body)
  }
  assert.ok(width && height && channels, '截圖的格式認不得，沒辦法判斷是不是空白')
  const raw = zlib.inflateSync(Buffer.concat(parts)), stride = width * channels, seen = new Map()
  let above = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const a = i < channels ? 0 : row[i - channels], b = above[i], c = i < channels ? 0 : above[i - channels]
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
      row[i] += [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
    }
    for (let x = 0; x < stride; x += channels) {
      const colour = row.readUIntBE(x, 3)
      seen.set(colour, (seen.get(colour) ?? 0) + 1)
    }
    above = row
  }
  return 1 - Math.max(...seen.values()) / (width * height)
}

const exeOf = pid => {
  try { return fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '') } catch { return '' }
}

export const ancestry = (pid, read = p => fs.readFileSync(`/proc/${p}/stat`, 'utf8'), exe = exeOf) => {
  const chain = []
  for (let p = pid; p > 0 && chain.length < 32; p = parentOf(read(p))) chain.push({ pid: p, exe: exe(p) })
  return chain
}

const pidsRunning = file => fs.readdirSync('/proc').filter(n => /^\d+$/.test(n)).map(Number).filter(p => exeOf(p) === file)

const startedHere = (pid, box) => {
  try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').includes(box) } catch { return false }
}

const alive = pid => {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)[0] !== 'Z' } catch { return false }
}

const waitFor = async (what, probe, seconds = 60) => {
  const end = Date.now() + seconds * 1000
  let last
  for (;;) {
    try {
      const v = await probe()
      if (v) return v
      last = v
    } catch (e) { last = e.message }
    if (Date.now() > end) throw new Error(`等了 ${seconds} 秒仍沒有等到：${what}（最後一次看到：${JSON.stringify(last)}）`)
    await sleep(500)
  }
}

const wd = async (method, url, body) => {
  const res = await fetch(DRIVER + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(150_000) })
  const text = await res.text()
  let value
  try { value = JSON.parse(text).value } catch { throw new Error(`${method} ${url} 回了看不懂的內容：${text.slice(0, 500)}`) }
  if (!res.ok) throw new Error(`${method} ${url} 失敗：${JSON.stringify(value)}`)
  return value
}

async function main() {
  const app = path.resolve(process.env.ASN_APP ?? '')
  const out = path.resolve(process.env.ASN_CHECK_OUT ?? 'linux-desktop-check')
  const shotsOnly = process.env.ASN_SHOTS_ONLY === 'true'
  assert.ok(process.platform === 'linux', '這支檢查只能在 Linux 上跑')
  assert.ok(process.env.ASN_APP && fs.existsSync(app), `找不到要檢查的 ASN 執行檔（ASN_APP=${process.env.ASN_APP ?? '沒有給'}）`)
  fs.mkdirSync(out, { recursive: true })
  const logFile = path.join(out, 'check.log')
  const log = line => { console.log(line); fs.appendFileSync(logFile, `${line}\n`) }

  const box = tmpDir('asnci-')
  const home = path.join(box, 'h'), data = path.join(box, 'd'), records = path.join(box, 'r'), work = path.join(box, 'w')
  const bin = path.join(home, '.local', 'bin')
  for (const dir of [home, data, records, work, bin]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(bin, 'claude'), fakeClaudeScript(records), { mode: 0o755 })
  fs.writeFileSync(path.join(data, 'login.bin'), JSON.stringify({ refresh_token: 'ci-refresh', email: 'ci@example.com' }), { mode: 0o600 })
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ window_name: 'H-ASN' }))
  fs.writeFileSync(path.join(data, 'asn-me.json'), JSON.stringify(settingMe(SETTINGS_CAT)))

  const relay = await startFakeRelay({ node: 'H', members: [{ id: 'H', name: '檢查用電腦', kind: 'claude', agents: [] }] })
  const env = {
    ...process.env, ...webkitEnv(), HOME: home, ASN_DATA: data, PATH: `${bin}:${process.env.PATH}`, SHELL: '/bin/sh',
    ASN_RELAY_URL: relay.url, ASN_RELAY_ID: 'H', ASN_RELAY_KEY: FAKE_KEY, ASN_RELAY_ANON_KEY: '',
  }
  for (const k of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'WEZTERM_UNIX_SOCKET', 'CLAUDE_CONFIG_DIR']) delete env[k]

  let driver = null
  let session = ''

  const stopDriver = () => {
    if (driver?.pid) { try { process.kill(-driver.pid, 'SIGTERM') } catch (e) { log(`收掉 tauri-driver 時：${e.message}`) } }
    driver = null
  }

  const invoke = async (cmd, args = {}) => {
    const r = await wd('POST', `/session/${session}/execute/async`, {
      script: 'const done = arguments[arguments.length - 1]; window.__TAURI__.core.invoke(arguments[0], arguments[1]).then(v => done({ ok: v ?? null }), e => done({ err: String(e) }))',
      args: [cmd, args],
    })
    if ('err' in r) throw new Error(`指令 ${cmd} 失敗：${r.err}`)
    return r.ok
  }

  const run = script => wd('POST', `/session/${session}/execute/sync`, { script, args: [] })

  const shot = async shotLabel => {
    const b64 = await wd('GET', `/session/${session}/screenshot`)
    const png = Buffer.from(b64, 'base64')
    fs.writeFileSync(path.join(out, `${shotLabel}.png`), png)
    log(`已截圖 ${shotLabel}.png`)
    assert.ok(shotLabel === 'failed' || inkRatio(png) > 0.01, `${shotLabel}.png 幾乎整片同一個顏色，畫面沒有畫出來`)
  }

  const openApp = async label => {
    const fd = fs.openSync(path.join(out, `app-${label}.log`), 'a')
    driver = spawn('tauri-driver', [], { env, stdio: ['ignore', fd, fd], detached: true })
    driver.on('error', e => log(`tauri-driver 起不來：${e.message}`))
    await waitFor('tauri-driver 可以連線', async () => (await fetch(`${DRIVER}/status`)).ok, 30)
    session = (await wd('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } })).sessionId
    await wd('POST', `/session/${session}/timeouts`, { script: 120_000 })
    await waitFor('名單視窗載入完成', async () => {
      for (const handle of await wd('GET', `/session/${session}/window/handles`)) {
        await wd('POST', `/session/${session}/window`, { handle })
        if (await run('return location.pathname.endsWith("list.html") && !!window.__TAURI__')) return true
      }
      return false
    }, 90)
    log(`ASN 開起來了（${label}）`)
  }

  const painted = () => waitFor('名單畫面畫出來', () => run('const app = document.querySelector("#app"); return !!app && !app.hasAttribute("v-cloak") && app.innerText.trim().length > 0'), 90)

  const quitApp = async () => {
    await run('setTimeout(() => window.__TAURI__.core.invoke("quit_app"), 200); return true')
    await waitFor('ASN 程序結束', () => pidsRunning(app).length === 0, 30)
    await wd('DELETE', `/session/${session}`).catch(e => log(`結束瀏覽器工作階段時：${e.message}`))
    stopDriver()
    await waitFor('tauri-driver 放掉連線埠', () => fetch(`${DRIVER}/status`).then(() => false, () => true), 20)
  }

  const shootSettings = async label => {
    await wd('POST', `/session/${session}/window/rect`, { width: 900, height: 900 })
    try {
      await waitFor('設定頁出現「夥伴」那一段', () => run(`const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(SECTION_TEXT)} && e.getClientRects().length); if (!el) return false; el.scrollIntoView({ block: 'start' }); return true`), 45)
      await sleep(1500)
      log(`設定頁文字（${label}）：\n${await run('return document.querySelector("#app").innerText')}`)
    } finally {
      await shot(`settings-${label}`)
    }
  }

  const wezRoot = path.join(home, '.local', 'share', 'ASN', 'wezterm')
  const wezDir = () => {
    const name = fs.existsSync(wezRoot) && fs.readdirSync(wezRoot).find(n => /-asn\.\d+-ubuntu-[\d.]+$/.test(n) && fs.existsSync(path.join(wezRoot, n, 'wezterm-mux-server')))
    return name ? path.join(wezRoot, name) : ''
  }

  const wezCli = (...args) => {
    const r = spawnSync(path.join(wezDir(), 'wezterm'), ['cli', '--no-auto-start', ...args], { env: { ...env, WEZTERM_UNIX_SOCKET: path.join(home, '.local', 'share', 'ASN', 'm', 'sock') }, encoding: 'utf8', timeout: 20_000 })
    assert.equal(r.status, 0, `wezterm cli ${args.join(' ')} 失敗：${r.stderr || r.error?.message}`)
    return r.stdout
  }

  const fakePids = () => (fs.existsSync(path.join(records, 'pids')) ? fs.readFileSync(path.join(records, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number) : [])

  const beating = async () => {
    const file = path.join(records, 'beat')
    const before = fs.statSync(file).size
    await sleep(2500)
    return fs.statSync(file).size > before
  }

  const sidOf = pid => sessionOf(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'))

  const muxOf = pid => {
    const chain = ancestry(pid)
    log(`假 claude 的父程序鏈：\n${chain.map(p => `  ${p.pid} ${p.exe || '（讀不到執行檔）'}`).join('\n')}`)
    const mux = chain.find(p => path.basename(p.exe) === 'wezterm-mux-server')
    assert.ok(mux, '夥伴沒有掛在 wezterm-mux-server 底下')
    const host = chain.find(p => p.exe === app)
    if (host) assert.notEqual(sidOf(mux.pid), sidOf(host.pid), '終端服務跟 ASN 同一個工作階段，會被一起收掉')
    assert.equal(sidOf(mux.pid), mux.pid, '終端服務沒有自己的工作階段')
    return mux.pid
  }

  try {
    await openApp('first')
    if (shotsOnly) {
      await shootSettings('current')
      await quitApp()
      log('只截設定頁，檢查結束；這次沒有開夥伴')
      return
    }
    await waitFor('ASN 自己下載好 WezTerm', wezDir, 420)
    log(`ASN 取得的 WezTerm：${path.basename(wezDir())}`)
    await quitApp()

    await openApp('launch')
    await shootSettings('ready')
    const prefs = await invoke('launch_prefs_get')
    await invoke('launch_prefs_set', { prefs: { ...prefs, cwdAllow: [...(prefs?.cwdAllow ?? []), work] } })
    const launched = await invoke('partner_launch_local', { req: { profile: 'claude', name: PARTNER, cwd: work } })
    log(`開新夥伴的回覆：${JSON.stringify(launched)}`)
    assert.equal(launched.mode, 'window')
    assert.equal(launched.in_term_service, true, '夥伴沒有開在終端服務裡')
    const pid = await waitFor('假 claude 開起來', () => fakePids()[0], 60)
    const muxPid = muxOf(pid)
    const pane = await waitFor('ASN 認得這位夥伴的窗格', () => invoke('term_view_pane', { typed: PARTNER }), 30)
    log(`ASN 記的窗格：${JSON.stringify(pane)}`)
    await sleep(8000)
    assert.ok(alive(pid) && await beating(), '夥伴開起來不久就停了')
    await painted()
    await sleep(1500)
    await shot('after-launch')

    await quitApp()
    assert.ok(alive(pid), 'ASN 關掉後夥伴跟著結束了')
    assert.ok(alive(muxPid), 'ASN 關掉後終端服務跟著結束了')
    assert.ok(await beating(), 'ASN 關掉後夥伴沒有繼續跑')
    log('ASN 已關閉，夥伴與終端服務都還在跑')

    await openApp('reattach')
    const again = await waitFor('重開的 ASN 接回同一個窗格', async () => {
      const found = await invoke('term_view_pane', { typed: PARTNER })
      return found?.id === pane.id && found
    }, 90)
    log(`重開後 ASN 記的窗格：${JSON.stringify(again)}`)
    assert.equal(fakePids().length, 1, '重開後夥伴被開了第二次')
    assert.equal(muxOf(pid), muxPid, '重開後換了另一個終端服務')
    const panes = JSON.parse(wezCli('list', '--format', 'json'))
    const screens = panes.map(p => wezCli('get-text', '--pane-id', String(p.pane_id)).trimEnd())
    const screen = screens.find(s => s.includes(MARKER))
    log(`終端服務有 ${panes.length} 個窗格；重開後讀到的夥伴畫面：\n${screen ?? screens.join('\n---\n')}`)
    assert.ok(screen, '重開後讀不到夥伴原本的畫面')
    await painted()
    await sleep(1500)
    await shot('after-reattach')
    await quitApp()
    log('檢查通過')
  } catch (e) {
    log(`檢查沒過：${e.stack ?? e.message}`)
    if (session && driver) await shot('failed').catch(err => log(`失敗當下截不到圖：${err.message}`))
    process.exitCode = 1
  } finally {
    stopDriver()
    const mux = wezDir() ? pidsRunning(path.join(wezDir(), 'wezterm-mux-server')) : []
    for (const pid of [...pidsRunning(app).filter(p => startedHere(p, box)), ...mux, ...fakePids()]) {
      try { process.kill(pid, 'SIGTERM') } catch (e) { if (e.code !== 'ESRCH') log(`收尾時關不掉 ${pid}：${e.message}`) }
    }
    const logs = fs.readdirSync(box, { recursive: true }).filter(f => String(f).endsWith('.log'))
    for (const f of logs) fs.copyFileSync(path.join(box, String(f)), path.join(out, String(f).replaceAll(path.sep, '_')))
    await relay.close()
  }
}

if (isMainScript(import.meta.url)) await main()
