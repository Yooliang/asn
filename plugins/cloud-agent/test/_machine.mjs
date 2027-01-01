import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { install, pluginDir, sleep, tmp } from './_helpers.mjs'

export const NO_PROC = process.platform === 'linux' ? false : 'start.sh 與「看是不是自己這個資料夾的程式」要在 Linux 上跑'
const LOCAL_ONLY = `const real = fetch\nglobalThis.fetch = (u, o) => (String(u).startsWith('http://127.') ? real(u, o) : Promise.reject(new Error('只連本機')))`
export const read = f => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
export const running = pid => { try { process.kill(pid, 0) } catch { return false } return read(`/proc/${pid}/cmdline`) !== '' }
export const until = async (ok, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (ok()) return true; await sleep(50) } return false }

export async function machine(work) {
  const st = await startFakeRelay({ node: 'cloudx' }), h = tmp(), mine = []
  st.approveAfter = 1
  const bin = path.join(h, 'bin'), pre = path.join(h, 'pre.mjs')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(pre, LOCAL_ONLY)
  const clean = { HOME: h, PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), NODE_OPTIONS: `--import ${pathToFileURL(pre).href}` }
  const node = (name, relayEnv = '') => {
    const d = path.join(h, name)
    fs.mkdirSync(d)
    install(d)
    fs.copyFileSync(path.join(pluginDir, 'bash/start.sh'), path.join(d, 'start.sh'))
    if (relayEnv) fs.writeFileSync(path.join(d, 'relay.env'), relayEnv)
    return d
  }
  const open = (cmd, args, env = {}, cwd = h) => {
    const c = spawn(cmd, args, { env: { ...clean, ...env }, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    c.out = ''; c.err = ''
    c.stdout.on('data', x => (c.out += x)); c.stderr.on('data', x => (c.err += x))
    c.gone = new Promise(r => c.on('close', r))
    mine.push(c)
    return c
  }
  const run = async (...args) => { const c = open(...args), status = await c.gone; return { status, out: c.out.trim(), err: c.err.trim() } }
  const pidOf = (d, file = 'recv.pid') => Number(read(path.join(d, file)))
  const settings = (d, more = {}) => ({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: '小明', ASN_RECV_POLL_MS: '300', ...more })
  try { await work({ st, h, node, open, run, pidOf, settings }) }
  finally {
    for (const c of mine) if (c.exitCode === null && !c.signalCode) try { process.kill(-c.pid) } catch {}
    const left = () => (NO_PROC ? [] : fs.readdirSync('/proc').filter(pid => /^\d+$/.test(pid) && read(`/proc/${pid}/cmdline`).includes(h)))
    for (const pid of left()) try { process.kill(Number(pid)) } catch {}
    await until(() => left().length === 0)
    for (const c of mine) await c.gone
    await st.close()
    fs.rmSync(h, { recursive: true, force: true })
  }
}
