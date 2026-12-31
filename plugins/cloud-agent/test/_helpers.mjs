import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SHARED_FILES, sourceText } from '../build.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const pluginDir = path.join(here, '..')
export const repoDir = path.join(here, '../../..')
export const skillDir = path.join(repoDir, 'site_official/public/skill')
export const doc = fs.readFileSync(path.join(skillDir, 'asn-cloud-agent.md'), 'utf8').replace(/\r\n/g, '\n')

const NODE_FILES = ['lib', 'claim', 'recv', 'link', 'send', 'inbox', 'room', 'watch', 'attach', 'check', 'status', 'report-data', 'report', 'ops', 'claude-hook', 'ledger-files', 'ledger-book', 'ledger-local', 'ledger-mail'].map(n => `node/${n}.mjs`)
const SHARED_NODE = Object.keys(SHARED_FILES).filter(f => f.endsWith('.mjs'))

export const blocks = () => Object.fromEntries([...NODE_FILES, ...SHARED_NODE].map(f => [path.basename(f), sourceText(f)]))
export const pollSource = () => sourceText('python/poll.py').replace(/\n$/, '')

export const runNode = (args, env) => new Promise(res => {
  const c = spawn(process.execPath, args, { env, windowsHide: true })
  let stdout = '', stderr = ''
  c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
  c.on('close', status => res({ status, stdout, stderr }))
})
export const runPython = (args, env) => new Promise(res => {
  const c = spawn('python3', args, { env, windowsHide: true })
  let stdout = '', stderr = ''
  c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
  c.on('close', status => res({ status, stdout, stderr }))
})
export const sleep = ms => new Promise(r => setTimeout(r, ms))
export const wholeRows = text => text.split('\n').slice(0, -1).filter(Boolean).map(l => JSON.parse(l))
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-doc-test-'))
export const install = dir => { for (const [n, src] of Object.entries(blocks())) fs.writeFileSync(path.join(dir, n), src) }
export const cleanEnv = extra => {
  const e = { ...process.env, ...extra }
  for (const k of Object.keys(e)) if (/^(ASN|IRORI)_/.test(k) && !(k in extra)) delete e[k]
  return e
}
