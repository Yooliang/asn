import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pickReleases, manifestOf, buildSite } from '../../../release/download_site.mjs'
import { headlessNames } from '../../../release/linux_latest_lib.mjs'

const INSTALL = fileURLToPath(new URL('../../../site/public/install.sh', import.meta.url))
const hex = b => crypto.createHash('sha256').update(b).digest('hex')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'asn-dl-'))

function signer() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const id = crypto.randomBytes(8)
  const b64 = parts => Buffer.concat(parts).toString('base64')
  const shell = lines => Buffer.from(`${lines.join('\n')}\n`).toString('base64')
  const pubkeyText = shell(['untrusted comment: test', b64([Buffer.from('Ed'), id, publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)])])
  const sign = (name, bytes) => {
    const sig = crypto.sign(null, crypto.createHash('blake2b512').update(bytes).digest(), privateKey)
    const trusted = `timestamp:1\tfile:${name}`
    return shell(['untrusted comment: test', b64([Buffer.from('ED'), id, sig]), `trusted comment: ${trusted}`, crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey).toString('base64')])
  }
  return { pubkeyText, sign }
}

function releasesOf(versions, key) {
  const files = new Map()
  const releases = versions.map(version => {
    for (const name of headlessNames(version)) {
      const bytes = Buffer.from(`內容 ${name}`)
      files.set(name, bytes)
      files.set(`${name}.sig`, Buffer.from(key.sign(name, bytes)))
    }
    const assets = headlessNames(version).flatMap(n => [n, `${n}.sig`]).map(name => ({ name, size: files.get(name).length }))
    return { tag_name: `v${version}`, draft: false, prerelease: false, assets }
  })
  const fetchFn = async url => new Response(files.get(decodeURIComponent(url.split('/').pop())))
  return { releases, files, fetchFn }
}

test('只留最近三版齊全的正式版，版號照數字排，沒有無畫面版檔案的版本跳過', () => {
  const { releases } = releasesOf(['0.3.9', '0.3.30', '0.3.8', '0.3.10'], signer())
  const others = [
    { tag_name: 'v0.3.31', draft: false, prerelease: false, assets: [{ name: 'ASN_0.3.31_x64-setup.exe', size: 1 }] },
    { tag_name: 'v0.4.0', draft: true, prerelease: false, assets: [] },
    { tag_name: 'wezterm-1', draft: false, prerelease: true, assets: [] },
  ]
  assert.deepEqual(manifestOf(pickReleases([...releases, ...others])).versions.map(v => v.version), ['0.3.30', '0.3.10', '0.3.9'])
})

test('某一版只有部分檔案：失敗', () => {
  const { releases } = releasesOf(['0.3.30'], signer())
  releases[0].assets.pop()
  assert.throws(() => pickReleases(releases), /檔案不齊/)
})

test('組出的目錄有每版的檔、SHA256SUMS 與 latest.json；簽章對不上就失敗', async () => {
  const key = signer()
  const { releases, files, fetchFn } = releasesOf(['0.3.30'], key)
  const out = tmp()
  await buildSite(pickReleases(releases), { out, pubkeyText: key.pubkeyText, fetchFn })
  const name = 'asn-cli_0.3.30_linux_aarch64'
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8')).version, '0.3.30')
  assert.ok(fs.readFileSync(path.join(out, '0.3.30', 'SHA256SUMS'), 'utf8').includes(`${hex(files.get(name))}  ${name}\n`))
  const bytes = Buffer.from(files.get(name))
  bytes[0] ^= 1
  files.set(name, bytes)
  await assert.rejects(buildSite(pickReleases(releases), { out, pubkeyText: key.pubkeyText, fetchFn }), /驗簽沒過/)
  assert.ok(!fs.existsSync(path.join(out, 'latest.json')))
})

const hasSh = spawnSync('sh', ['-c', 'command -v sha256sum'], { encoding: 'utf8' }).status === 0
const skip = !hasSh && '找不到 sh 與 sha256sum'

function install({ os: osName = 'Linux', machine = 'x86_64', uid = '1000', tamper = false, script = fs.readFileSync(INSTALL, 'utf8') } = {}) {
  const dir = tmp()
  const bin = path.join(dir, 'bin'), site = path.join(dir, 'site')
  fs.mkdirSync(bin)
  fs.mkdirSync(path.join(site, '9.8.7'), { recursive: true })
  const key = signer()
  const { releases, fetchFn } = releasesOf(['9.8.7'], key)
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  stub('uname', `if [ "$1" = -s ]; then echo ${osName}; else echo ${machine}; fi`)
  stub('id', `echo ${uid}`)
  stub('sudo', 'echo "sudo $*" >> "$ASN_TEST_DIR/calls"; "$@"')
  stub('mkdir', 'case "$*" in *usr/local*) exit 0 ;; esac; PATH=/usr/bin:/bin exec mkdir "$@"')
  stub('install', 'echo "install $4" >> "$ASN_TEST_DIR/calls"')
  stub('curl', 'for a; do url=$a; [ "$prev" = -o ] && out=$a; prev=$a; done; for url; do :; done; cp "$ASN_TEST_DIR/site/${url#https://asn-download.web.app/}" "$out"')
  return buildSite(pickReleases(releases), { out: site, pubkeyText: key.pubkeyText, fetchFn }).then(() => {
    if (tamper) fs.appendFileSync(path.join(site, '9.8.7', `asn-cli_9.8.7_linux_${machine}`), 'x')
    const r = spawnSync('sh', ['-c', 'cd "$0" && ASN_TEST_DIR=$(pwd) && export ASN_TEST_DIR && PATH="$ASN_TEST_DIR/bin:$PATH" && export PATH && sh', dir.replaceAll('\\', '/')], { input: script, encoding: 'utf8' })
    const callsFile = path.join(dir, 'calls')
    return { ...r, calls: fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8') : '' }
  })
}

test('install.sh：兩種架構都裝兩個檔，不是 root 時用 sudo，最後提示登入', { skip }, async () => {
  for (const machine of ['x86_64', 'aarch64']) {
    const r = await install({ machine })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /下一步：asn-bridge login/)
    assert.match(r.calls, /sudo install -m 755 .*\/usr\/local\/bin\/asn-bridge\n/)
    assert.match(r.calls, /sudo install -m 755 .*\/usr\/local\/bin\/asn-cli\n/)
  }
  const asRoot = await install({ uid: '0' })
  assert.equal(asRoot.status, 0, asRoot.stderr)
  assert.doesNotMatch(asRoot.calls, /sudo/)
})

test('install.sh：sha256 對不上就停，一個檔都不裝', { skip }, async () => {
  const r = await install({ tamper: true })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /sha256 對不上/)
  assert.equal(r.calls, '')
})

test('install.sh：不是 Linux、或其他架構，明確報錯', { skip }, async () => {
  const mac = await install({ os: 'Darwin' })
  assert.match(mac.stderr, /只支援 Linux/)
  const arm32 = await install({ machine: 'armv7l' })
  assert.match(arm32.stderr, /不支援的處理器架構/)
  assert.equal(mac.calls + arm32.calls, '')
})

test('install.sh：下載中斷只拿到前半段時什麼都不做', { skip }, async () => {
  const text = fs.readFileSync(INSTALL, 'utf8')
  const r = await install({ script: text.slice(0, text.lastIndexOf('\nmain')) })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout + r.calls, '')
})
