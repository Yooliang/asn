import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseTriggerPaths } from '../../../ci/premerge-check.mjs'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

const SKIP = new Set([
  '.gitattributes',
  '.gitignore',
  'AGENTS.md',
  'CLAUDE.md',
  'LICENSE',
  'README.md',
  'SECURITY.md',
  'THIRD_PARTY_NOTICES.md',
  'archive',
  'cloudflare',
  'patches',
  'site_console',
  'site_demo',
  'site_download',
  'site_liff',
  'site_webapp',
  'tools',
])

const undecided = (topLevels, registered) => topLevels.filter(name => !registered.has(name) && !SKIP.has(name))

test('#8415 Linux 建置範圍：每個最上層路徑都要登記進推主線清單或明列略過', () => {
  const yaml = fs.readFileSync(path.join(repoRoot, '.github/workflows/asn-linux-build.yml'), 'utf8')
  const paths = parseTriggerPaths(yaml, 'push').paths
  assert.ok(Array.isArray(paths) && paths.length >= 10, '推主線路徑清單讀不到')
  const registered = new Set(paths.map(p => p.split('/')[0]))
  for (const name of ['app', 'ci', 'shared', 'supabase']) assert.ok(registered.has(name), `清單應含 ${name}`)
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean)
  const topLevels = [...new Set(tracked.map(f => f.split('/')[0]))].sort()
  assert.ok(topLevels.includes('app') && topLevels.includes('docs'), '最上層清單沒抓到既有資料夾')
  assert.deepEqual(undecided(topLevels, registered), [], '有最上層路徑沒人決定要不要進 Linux 建置範圍：加進 asn-linux-build.yml 的推主線清單，或在本測試的略過名單明列')
  assert.deepEqual([...SKIP].filter(name => registered.has(name)), [], '已登記進推主線清單的路徑要從略過名單拿掉')
  assert.deepEqual([...SKIP].filter(name => !topLevels.includes(name)), [], '略過名單裡有已經不存在的最上層路徑，要拿掉')
  assert.deepEqual(undecided(['mystery-top', 'app', 'tools'], registered), ['mystery-top'], '沒登記的新資料夾要被抓出來')
})
