import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SCRIPT = new URL('../../ci/apt-install.sh', import.meta.url)
const scriptPath = path.resolve(decodeURIComponent(SCRIPT.pathname.replace(/^\/([A-Za-z]:)/, '$1')))
const hasBash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok'
const DEFAULT_MIRROR = 'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/'
const AZURE_MIRROR = 'http://azure.archive.ubuntu.com/ubuntu/'
const ARCHIVE_MIRROR = 'http://archive.ubuntu.com/ubuntu/'

function runScenario({ curlBody, aptBody, mirrorFile = false, defaultMirror = DEFAULT_MIRROR }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apt-install-1810-'))
  try {
    const sourcesDir = path.join(tmp, 'sources.list.d')
    const binDir = path.join(tmp, 'bin')
    fs.mkdirSync(sourcesDir)
    fs.mkdirSync(binDir)
    const mirrorsFile = path.join(tmp, 'apt-mirrors.txt')
    if (mirrorFile) fs.writeFileSync(mirrorsFile, `${DEFAULT_MIRROR}\n`)
    const defaultUri = mirrorFile ? `mirror+file:${mirrorsFile}` : defaultMirror
    fs.writeFileSync(path.join(sourcesDir, 'ubuntu.sources'), `Types: deb\nURIs: ${defaultUri}\nSuites: noble\nComponents: main universe\n`)
    const sourcesList = path.join(tmp, 'sources.list')
    fs.writeFileSync(sourcesList, `deb ${defaultMirror} noble main\n`)
    const stub = (name, body) => {
      const file = path.join(binDir, name)
      fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`)
      fs.chmodSync(file, 0o755)
    }
    stub('sudo', 'exec "$@"')
    stub('dpkg', 'exit 0')
    stub('curl', curlBody)
    stub('apt-get', aptBody)
    const updateRecord = path.join(tmp, 'updates.txt')
    const curlRecord = path.join(tmp, 'curls.txt')
    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}`, APT_SOURCES_DIR: sourcesDir, APT_SOURCES_LIST: sourcesList, APT_RECORD: updateRecord, CURL_RECORD: curlRecord }
    delete env.APT_DEB_CACHE
    delete env.APT_LISTS_CACHE
    delete env.APT_MIRROR_PROBE
    const r = spawnSync('bash', [scriptPath, '--no-install-recommends', 'fonts-noto-cjk'], { encoding: 'utf8', env })
    const readLines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [])
    const sources = fs.readFileSync(path.join(sourcesDir, 'ubuntu.sources'), 'utf8')
    const list = fs.readFileSync(sourcesList, 'utf8')
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, updates: readLines(updateRecord), curls: readLines(curlRecord), sources, list }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

const recordUpdate = [
  'for a in "$@"; do',
  '  if [ "$a" = update ]; then grep -Eoh "https?://[^[:space:]]+" "$APT_SOURCES_DIR/ubuntu.sources" | head -n 1 >> "$APT_RECORD"; fi',
  'done',
].join('\n')
const aptOk = `${recordUpdate}\nexit 0`
const curlTimes = [
  'echo "$@" >> "$CURL_RECORD"',
  'for a in "$@"; do url=$a; done',
  'case "$url" in',
  '  *ec2*) echo 0.30 ;;',
  '  *azure*) echo 0.20 ;;',
  '  *archive.ubuntu.com*) echo 0.10 ;;',
  '  *) exit 6 ;;',
  'esac',
].join('\n')

test('#1810 探測最快的鏡像先用：第 1 輪就換到最快的 archive', { skip: !hasBash && '這台沒有 bash' }, () => {
  const r = runScenario({ curlBody: curlTimes, aptBody: aptOk })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.deepEqual(r.updates, [ARCHIVE_MIRROR])
  assert.equal(r.curls.length, 3)
  for (const line of r.curls) {
    assert.match(line, /--connect-timeout 5/)
    assert.match(line, /--max-time 5/)
    assert.match(line, /dists\/noble\/InRelease$/)
  }
  const order = r.stdout.split('\n').find(line => line.includes('鏡像順序（探測排序）'))
  assert.ok(order, r.stdout)
  assert.ok(order.indexOf(ARCHIVE_MIRROR) < order.indexOf(AZURE_MIRROR), order)
  assert.ok(order.indexOf(AZURE_MIRROR) < order.indexOf(DEFAULT_MIRROR), order)
})

test('#1810 三個鏡像探測都失敗時用原順序：預設、azure、archive 依序試', { skip: !hasBash && '這台沒有 bash' }, () => {
  const curlFail = 'echo "$@" >> "$CURL_RECORD"\nexit 28'
  const aptOnlyArchive = [
    recordUpdate,
    'for a in "$@"; do',
    '  if [ "$a" = update ]; then grep -qs "URIs: http://archive.ubuntu.com/ubuntu/" "$APT_SOURCES_DIR/ubuntu.sources" || exit 100; fi',
    'done',
    'exit 0',
  ].join('\n')
  const r = runScenario({ curlBody: curlFail, aptBody: aptOnlyArchive })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.match(r.stdout, /三個鏡像探測都失敗/)
  assert.deepEqual(r.updates, [DEFAULT_MIRROR, AZURE_MIRROR, ARCHIVE_MIRROR])
})

test('#1810 部分鏡像探測失敗排在成功者之後，不擋最快的先用', { skip: !hasBash && '這台沒有 bash' }, () => {
  const curlPartial = [
    'echo "$@" >> "$CURL_RECORD"',
    'for a in "$@"; do url=$a; done',
    'case "$url" in',
    '  *ec2*) exit 28 ;;',
    '  *azure*) echo 0.20 ;;',
    '  *archive.ubuntu.com*) echo 0.10 ;;',
    '  *) exit 28 ;;',
    'esac',
  ].join('\n')
  const r = runScenario({ curlBody: curlPartial, aptBody: aptOk })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.deepEqual(r.updates, [ARCHIVE_MIRROR])
  const order = r.stdout.split('\n').find(line => line.includes('鏡像順序（探測排序）'))
  assert.ok(order, r.stdout)
  assert.ok(order.indexOf(ARCHIVE_MIRROR) < order.indexOf(AZURE_MIRROR), order)
  assert.ok(order.indexOf(AZURE_MIRROR) < order.indexOf(DEFAULT_MIRROR), order)
})

test('#1810 預設鏡像是 mirror+file 時解析清單第一個網址來探測', { skip: !hasBash && '這台沒有 bash' }, () => {
  const r = runScenario({ curlBody: curlTimes, aptBody: aptOk, mirrorFile: true })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.deepEqual(r.updates, [ARCHIVE_MIRROR])
  assert.ok(r.curls.some(line => line.includes(`${DEFAULT_MIRROR}dists/noble/InRelease`)), r.curls.join('\n'))
})

test('#1810 非 ubuntu.com 預設鏡像無尾斜線也換得掉，後輪寫回預設', { skip: !hasBash && '這台沒有 bash' }, () => {
  const customDefault = 'http://mirror.example.com/ubuntu+mirror&test'
  const normalizedDefault = `${customDefault}/`
  const curlCustom = [
    'echo "$@" >> "$CURL_RECORD"',
    'for a in "$@"; do url=$a; done',
    'case "$url" in',
    '  *mirror.example.com*) echo 0.30 ;;',
    '  *azure*) echo 0.20 ;;',
    '  *archive.ubuntu.com*) echo 0.10 ;;',
    '  *) exit 6 ;;',
    'esac',
  ].join('\n')
  const aptOnlyDefault = [
    recordUpdate,
    'for a in "$@"; do',
    `  if [ "$a" = update ]; then grep -qsF "URIs: ${normalizedDefault}" "$APT_SOURCES_DIR/ubuntu.sources" || exit 100; fi`,
    'done',
    'exit 0',
  ].join('\n')
  const r = runScenario({ curlBody: curlCustom, aptBody: aptOnlyDefault, defaultMirror: customDefault })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.deepEqual(r.updates, [ARCHIVE_MIRROR, AZURE_MIRROR, normalizedDefault])
  assert.ok(r.sources.includes(`URIs: ${normalizedDefault}\n`), r.sources)
  assert.ok(r.list.includes(`deb ${normalizedDefault} noble main\n`), r.list)
})
