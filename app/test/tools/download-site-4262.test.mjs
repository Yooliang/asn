import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pickReleases, manifestOf, buildSite, main, previousRunSucceeded } from '../../../release/download_site.mjs'
import { headlessNames } from '../../../release/linux_latest_lib.mjs'

const INSTALL = fileURLToPath(new URL('../../../site/public/install.sh', import.meta.url))
const UNIT_TEMPLATE = fileURLToPath(new URL('../../../deploy/linux-bridge/asn-bridge.service', import.meta.url))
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

function releasesOf(versions, key, content = name => `內容 ${name}`) {
  const files = new Map()
  const releases = versions.map(version => {
    for (const name of headlessNames(version)) {
      const bytes = Buffer.from(content(name))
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

test('排程略過只在線上一致且上一輪成功時；上一輪紅掉就重新部署', async () => {
  const key = signer()
  const { releases } = releasesOf(['0.3.30'], key)
  const manifest = `${JSON.stringify(manifestOf(pickReleases(releases)), null, 2)}\n`
  const out = tmp()
  const env = { GITHUB_OUTPUT: path.join(out, 'output') }
  const fetchFn = async () => new Response(manifest)
  const deps = { releases: () => releases, out: path.join(out, 'site'), env, fetchFn, log: () => {} }
  assert.equal(await main(['--skip-if-current'], { ...deps, lastRunOk: () => true }), 0)
  assert.equal(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'deploy=false\n')
  fs.rmSync(env.GITHUB_OUTPUT)
  await main(['--skip-if-current'], { ...deps, lastRunOk: () => false })
  assert.equal(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'deploy=true\n')
  const runs = conclusion => previousRunSucceeded(() => ({ workflow_runs: [{ conclusion }] }))
  assert.deepEqual([runs('success'), runs('failure'), previousRunSucceeded(() => ({ workflow_runs: [] }))], [true, false, false])
})

test('--verify-online：線上和這次組的一樣才成功，不一樣就失敗', async () => {
  const key = signer()
  const { releases, fetchFn } = releasesOf(['0.3.30'], key)
  const out = tmp()
  await buildSite(pickReleases(releases), { out, pubkeyText: key.pubkeyText, fetchFn })
  const online = async url => new Response(fs.readFileSync(path.join(out, ...url.replace('https://asn-download.web.app/', '').split('/'))))
  assert.equal(await main(['--verify-online'], { out, fetchFn: online, log: () => {} }), 0)
  const stale = async url => (url.endsWith('SHA256SUMS') ? new Response('old') : online(url))
  assert.equal(await main(['--verify-online'], { out, fetchFn: stale, log: () => {} }), 1)
})

const hasSh = spawnSync('sh', ['-c', 'command -v sha256sum'], { encoding: 'utf8' }).status === 0
const skip = !hasSh && '找不到 sh 與 sha256sum'

const BRIDGE = `#!/bin/sh
echo "bridge $1 $(cat | wc -c | tr -d ' ')" >> "$ASN_TEST_DIR/calls"
if [ "$1" = login ]; then
  mkdir -p "$3"
  printf 'n-test' > "$3/node"
  echo NEWKEY > "$3/n-test.key"
  exit "\${ASN_TEST_LOGIN_EXIT:-0}"
fi
`

async function world() {
  const dir = tmp()
  const bin = path.join(dir, 'bin'), site = path.join(dir, 'site'), home = path.join(dir, 'home')
  for (const d of [bin, home, path.join(dir, 'dest'), path.join(dir, 'units'), path.join(site, '9.8.7')]) fs.mkdirSync(d, { recursive: true })
  const key = signer()
  const { releases, fetchFn } = releasesOf(['9.8.7'], key, name => (name.startsWith('asn-bridge') ? BRIDGE : `#!/bin/sh\necho ${name}\n`))
  await buildSite(pickReleases(releases), { out: site, pubkeyText: key.pubkeyText, fetchFn })
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  const read = rel => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : '')

  const run = ({ os: osName = 'Linux', machine = 'x86_64', uid = '1000', name = 'asn', sudoUser = '', asnUser = '', systemd = true, activeOther = '', loginExit = '0', curlFails = '', failing = {}, script = fs.readFileSync(INSTALL, 'utf8') } = {}) => {
    stub('uname', `if [ "$1" = -s ]; then echo ${osName}; else echo ${machine}; fi`)
    stub('id', `case "$*" in -u) echo ${uid} ;; -un) echo ${name} ;; '-u root') echo 0 ;; '-u asn') echo 1000 ;; '-u bob') echo 1001 ;; *) exit 1 ;; esac`)
    stub('sudo', 'echo "sudo $*" >> "$ASN_TEST_DIR/calls"; "$@"')
    stub('runuser', 'echo "runuser $2" >> "$ASN_TEST_DIR/calls"; shift 3; "$@"')
    stub('getent', 'echo "asn:x:1000:1000::$ASN_TEST_DIR/home:/bin/sh"')
    stub('sleep', 'exit 0')
    stub('claude', 'exit 0')
    stub('systemctl', `case "$1" in
  show-environment) exit ${systemd ? 0 : 1} ;;
  is-active) case "$3" in asn-bridge.service) [ -f "$ASN_TEST_DIR/active" ] || exit 3 ;; ${activeOther || 'none'}) ;; *) exit 3 ;; esac; exit 0 ;;
  cat) [ -f "$ASN_TEST_DIR/units/asn-bridge.service" ] || exit 1; exit 0 ;;
  show) case "$3" in
      --property=User) sed -n 's/^User=//p' "$ASN_TEST_DIR/units/asn-bridge.service" ;;
      *) sed -n 's/^Environment=//p' "$ASN_TEST_DIR/units/asn-bridge.service" | tr '\\n' ' '; echo ;;
    esac
    exit 0 ;;
  enable | restart) : > "$ASN_TEST_DIR/active" ;;
esac
echo "systemctl $*" >> "$ASN_TEST_DIR/calls"`)
    for (const tool of ['install', 'mv']) {
      fs.rmSync(path.join(bin, tool), { force: true })
      if (failing[tool]) stub(tool, `case "$*" in *${failing[tool]}*) exit 1 ;; esac\nPATH=/usr/bin:/bin exec ${tool} "$@"`)
    }
    stub('curl', (curlFails ? `for a; do case "$a" in *${curlFails}*) echo "curl: (22) 404" >&2; exit 22 ;; esac; done; ` : '') + 'for a; do [ "$prev" = -o ] && out=$a; prev=$a; url=$a; done; cp "$ASN_TEST_DIR/site/${url#https://asn-download.web.app/}" "$out"')
    const patched = script.replace('dest=/usr/local/bin\n', 'dest=$ASN_TEST_DIR/dest\n').replace('unit_dir=/etc/systemd/system\n', 'unit_dir=$ASN_TEST_DIR/units\n')
    const boot = 'cd "$0" && ASN_TEST_DIR=$(pwd) && export ASN_TEST_DIR && PATH="$ASN_TEST_DIR/bin:$PATH" && export PATH && sh'
    const r = spawnSync('sh', ['-c', boot, dir.replaceAll('\\', '/')], { input: patched, encoding: 'utf8', env: { ...process.env, SUDO_USER: sudoUser, ASN_USER: asnUser, ASN_TEST_LOGIN_EXIT: loginExit } })
    const calls = read('calls')
    fs.rmSync(path.join(dir, 'calls'), { force: true })
    return { ...r, calls }
  }
  return { dir, site, home, run, read }
}

const unitLines = text => text.split('\n').filter(l => l.trim() && !l.startsWith('#'))

test('install.sh：兩種架構都一行做完安裝、登入、啟用服務，登入不吃掉腳本本身', { skip }, async () => {
  for (const machine of ['x86_64', 'aarch64']) {
    const w = await world()
    const r = w.run({ machine })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.calls, /sudo install -m 755 .*\/\.asn-bridge\.new\n/)
    assert.match(r.calls, /sudo install -m 755 .*\/\.asn-cli\.new\n/)
    assert.match(r.calls, /bridge login 0\n/)
    assert.match(r.calls, /systemctl enable --now asn-bridge\.service\n/)
    assert.match(r.stdout, /開機會自動執行/)
  }
})

test('install.sh：寫出的服務和 deploy/linux-bridge/asn-bridge.service 逐行一致', { skip }, async () => {
  const w = await world()
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  const written = w.read('units/asn-bridge.service')
  const home = /^Environment=HOME=(.*)$/m.exec(written)[1]
  const root = home.slice(0, -'/home'.length)
  const want = fs.readFileSync(UNIT_TEMPLATE, 'utf8').replace(/\r\n/g, '\n').replaceAll('<USER>', 'asn').replaceAll('<HOME>', home).replaceAll('<NODE_ID>', 'n-test').replace('/usr/local/bin/asn-bridge', `${root}/dest/asn-bridge`)
  const got = unitLines(written).map(l => l.replace(`:${root}/bin`, ''))
  assert.deepEqual(got, unitLines(want))
})

test('install.sh：重跑不重新登入、不覆蓋金鑰、保留原本的服務設定，執行檔沒變就不重新啟動', { skip }, async () => {
  const w = await world()
  const first = w.run()
  assert.equal(first.status, 0, first.stderr)
  assert.doesNotMatch(first.calls, /systemctl restart/)
  fs.writeFileSync(path.join(w.home, '.asn', 'n-test.key'), 'OLDKEY')
  fs.appendFileSync(path.join(w.dir, 'units', 'asn-bridge.service'), '# 手動改過\n')
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.calls, /bridge login|systemctl restart/)
  assert.equal(w.read('home/.asn/n-test.key'), 'OLDKEY')
  assert.match(w.read('units/asn-bridge.service'), /# 手動改過/)
  fs.writeFileSync(path.join(w.dir, 'dest', 'asn-cli'), '舊版')
  const upgraded = w.run()
  assert.equal(upgraded.status, 0, upgraded.stderr)
  assert.match(upgraded.calls, /systemctl restart asn-bridge\.service/)
})

test('install.sh：服務已由帳號 asn 裝好時用 bob 重跑，停下、不登入、不換檔、不回報完成', { skip }, async () => {
  for (const who of [{ name: 'bob' }, { uid: '0', asnUser: 'bob' }, { uid: '0', sudoUser: 'bob' }]) {
    const w = await world()
    assert.equal(w.run().status, 0)
    fs.writeFileSync(path.join(w.dir, 'dest', 'asn-cli'), '舊版')
    const r = w.run(who)
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stderr, /已經用帳號 asn 裝好，這次要用的是 bob/)
    assert.doesNotMatch(r.calls, /bridge login|systemctl|install/)
    assert.doesNotMatch(r.stdout, /完成/)
    assert.equal(w.read('dest/asn-cli'), '舊版')
  }
})

test('install.sh：既有服務沿用它的 ASN_HOME 與節點；金鑰不在且服務沒跑就停下、不另外登入', { skip }, async () => {
  const w = await world()
  assert.equal(w.run().status, 0)
  const unit = path.join(w.dir, 'units', 'asn-bridge.service')
  const other = `${/^Environment=HOME=(.*)$/m.exec(fs.readFileSync(unit, 'utf8'))[1]}/other`
  fs.writeFileSync(unit, fs.readFileSync(unit, 'utf8').replace(/^Environment=ASN_HOME=.*$/m, `Environment=ASN_HOME=${other}`))
  fs.rmSync(path.join(w.dir, 'active'))
  const r = w.run()
  assert.equal(r.status, 1)
  assert.match(r.stderr, /找不到金鑰 .*\/other\/n-test\.key/)
  assert.doesNotMatch(r.calls, /bridge login/)
})

test('install.sh：既有服務用 root 跑時不接手', { skip }, async () => {
  const w = await world()
  fs.writeFileSync(path.join(w.dir, 'units', 'asn-bridge.service'), '[Service]\n')
  const r = w.run()
  assert.equal(r.status, 1)
  assert.match(r.stderr, /用 root 帳號執行/)
  assert.equal(r.calls, '')
})

test('install.sh：登入失敗要停，不裝服務', { skip }, async () => {
  const w = await world()
  const r = w.run({ loginExit: '1' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /登入沒有完成/)
  assert.doesNotMatch(r.calls, /systemctl/)
  assert.equal(w.read('units/asn-bridge.service'), '')
})

test('install.sh：下載失敗講白話並停下，什麼都不裝', { skip }, async () => {
  for (const curlFails of ['latest.json', 'SHA256SUMS', 'asn-cli_']) {
    const w = await world()
    const r = w.run({ curlFails })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /下載不到 .*請檢查網路後重跑/)
    assert.equal(r.calls, '')
    assert.equal(w.read('dest/asn-bridge'), '')
  }
})

test('install.sh：版號有非法字元就拒絕', { skip }, async () => {
  for (const version of ['../9.8.7', '9.8.7;id', '..', '9..8', '']) {
    const w = await world()
    fs.writeFileSync(path.join(w.site, 'latest.json'), `{\n  "version": "${version}"\n}\n`)
    const r = w.run()
    assert.equal(r.status, 1, version)
    assert.match(r.stderr, /讀不到下載站目前的版號/, version)
    assert.equal(r.calls, '')
  }
})

test('install.sh：第二個執行檔寫不進或換不了時，兩個都維持原樣', { skip }, async () => {
  for (const failing of [{ install: 'asn-cli.new' }, { mv: '.asn-cli.new' }]) {
    const w = await world()
    for (const name of ['asn-bridge', 'asn-cli']) fs.writeFileSync(path.join(w.dir, 'dest', name), `舊版 ${name}`)
    const r = w.run({ failing })
    assert.equal(r.status, 1, r.stdout)
    assert.deepEqual(fs.readdirSync(path.join(w.dir, 'dest')).sort(), ['asn-bridge', 'asn-cli'])
    assert.equal(w.read('dest/asn-bridge'), '舊版 asn-bridge')
    assert.equal(w.read('dest/asn-cli'), '舊版 asn-cli')
  }
})

test('install.sh：直接用 root 跑只裝執行檔，不登入、不裝服務，講清楚怎麼指定一般帳號', { skip }, async () => {
  const w = await world()
  const r = w.run({ uid: '0' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /不能用 root 跑/)
  assert.match(r.stderr, /ASN_USER=asn sh/)
  assert.doesNotMatch(r.calls, /bridge login|systemctl enable|sudo/)
  assert.equal(w.read('units/asn-bridge.service'), '')
  for (const who of [{ asnUser: 'root' }, { sudoUser: 'root' }]) {
    const again = w.run({ uid: '0', ...who })
    assert.equal(again.status, 1, again.stdout)
    assert.match(again.stderr, /不能用 root 跑/)
    assert.doesNotMatch(again.calls, /bridge login|systemctl enable/)
  }
})

test('install.sh：root 指定 ASN_USER 或經 sudo 執行時，用那個帳號登入與跑服務', { skip }, async () => {
  for (const who of [{ asnUser: 'asn' }, { sudoUser: 'asn' }]) {
    const w = await world()
    const r = w.run({ uid: '0', ...who })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.calls, /runuser asn\n/)
    assert.match(w.read('units/asn-bridge.service'), /^User=asn$/m)
  }
})

test('install.sh：沒有 systemd 時照樣安裝與登入，印出手動啟動指令', { skip }, async () => {
  const w = await world()
  const r = w.run({ systemd: false })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.calls, /bridge login/)
  assert.match(r.stdout, /手動啟動：asn-bridge run/)
  assert.equal(w.read('units/asn-bridge.service'), '')
})

test('install.sh：收件匣或自動回信服務正在跑時不動服務', { skip }, async () => {
  const w = await world()
  const r = w.run({ activeOther: 'asn-inbox.service' })
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.calls, /systemctl enable|systemctl restart/)
  assert.match(r.stdout, /執行檔已換成 9\.8\.7，但 asn-inbox\.service 正在跑/)
})

test('install.sh：sha256 對不上就停，一個檔都不裝', { skip }, async () => {
  const w = await world()
  fs.appendFileSync(path.join(w.site, '9.8.7', 'asn-cli_9.8.7_linux_x86_64'), 'x')
  const r = w.run()
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /sha256 對不上/)
  assert.equal(r.calls, '')
})

test('install.sh：不是 Linux、或其他架構，明確報錯', { skip }, async () => {
  const w = await world()
  const mac = w.run({ os: 'Darwin' })
  assert.match(mac.stderr, /只支援 Linux/)
  const arm32 = w.run({ machine: 'armv7l' })
  assert.match(arm32.stderr, /不支援的處理器架構/)
  assert.equal(mac.calls + arm32.calls, '')
})

test('install.sh：下載中斷只拿到前半段時什麼都不做', { skip }, async () => {
  const w = await world()
  const text = fs.readFileSync(INSTALL, 'utf8')
  const r = w.run({ script: text.slice(0, text.lastIndexOf('\nmain')) })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout + r.calls, '')
})
