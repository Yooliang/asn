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
import { compareVersions } from '../../../release/auto_publish_core.mjs'

const INSTALL = fileURLToPath(new URL('../../../site/public/install.sh', import.meta.url))
const UNIT_TEMPLATE = fileURLToPath(new URL('../../../deploy/linux-bridge/asn-bridge.service', import.meta.url))
const MOVE = fileURLToPath(new URL('../../../site/public/move-install.sh', import.meta.url))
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
[ "$1" != --help ] || echo selfcheck
[ "$1" != --version ] || echo "asn-bridge 9.8.7"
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
  fs.copyFileSync(MOVE, path.join(site, 'move-install.sh'))
  const lib = path.join(fs.realpathSync(home), '.local', 'lib', 'asn-bridge')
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
    stub('systemctl', String.raw`n=asn-bridge.service
case "$1" in show | cat) n=$2 ;; esac
u="$ASN_TEST_DIR/units/$n"
d="$ASN_TEST_DIR/units/$n.d/50-asn-self-update.conf"
both() { cat "$u" "$d" 2>/dev/null; }
case "$1" in
  show-environment) exit ${systemd ? 0 : 1} ;;
  is-active) case "$3" in asn-bridge.service) [ -f "$ASN_TEST_DIR/active" ] || exit 3 ;; ${activeOther || 'none'}) ;; *) exit 3 ;; esac; exit 0 ;;
  cat) [ -f "$u" ] || exit 1; exit 0 ;;
  show) case "$3" in
      --property=FragmentPath) [ ! -f "$u" ] || echo "$u" ;;
      --property=User) sed -n 's/^User=//p' "$u" ;;
      --property=Restart) both | sed -n 's/^Restart=//p' | tail -n 1 ;;
      --property=ExecStart) l=$(both | sed -n 's/^ExecStart=\(\/[^ ]* run.*\)$/\1/p' | tail -n 1); [ -z "$l" ] || echo "{ path=$(echo "$l" | cut -d' ' -f1) ; argv[]=$l ; ignore_errors=no ; pid=0 }" ;;
      --property=ExecStartPre) both | sed -n 's/^ExecStartPre=-\(.*\)$/{ path=guard ; argv[]=\1 ; ignore_errors=yes }/p' ;;
      *) sed -n 's/^Environment=//p' "$u" | tr '\n' ' '; echo ;;
    esac
    exit 0 ;;
  enable | restart) : > "$ASN_TEST_DIR/active" ;;
esac
echo "systemctl $*" >> "$ASN_TEST_DIR/calls"`)
    for (const tool of ['install', 'mv']) {
      fs.rmSync(path.join(bin, tool), { force: true })
      if (failing[tool]) stub(tool, `case "$*" in *${failing[tool]}*) exit 1 ;; esac\nPATH=/usr/bin:/bin exec ${tool} "$@"`)
    }
    stub('curl', (curlFails ? `for a; do case "$a" in *${curlFails}*) echo "curl: (22) 404" >&2; exit 22 ;; esac; done; ` : '') + 'for a; do [ "$prev" = -o ] && out=$a; prev=$a; url=$a; done; cp "$ASN_TEST_DIR/site/${url#https://*/}" "$out"')
    const patched = script.replace('system_dir=/usr/local/bin\n', 'system_dir=$ASN_TEST_DIR/dest\n').replace('unit_dir=/etc/systemd/system\n', 'unit_dir=$ASN_TEST_DIR/units\n')
    const boot = 'cd "$0" && ASN_TEST_DIR=$(pwd) && export ASN_TEST_DIR && PATH="$ASN_TEST_DIR/bin:$PATH" && export PATH && sh'
    const top = dir.replaceAll('\\', '/')
    const move = { ASN_MOVE_TEST: '1', ASN_MOVE_SYSTEMCTL: `${top}/bin/systemctl`, ASN_MOVE_UNIT_DIR: `${top}/units`, ASN_MOVE_LIB_DIR: `${top}/guard`, ASN_MOVE_HOME: `${top}/home`, ASN_MOVE_SETTLE: '0' }
    const r = spawnSync('sh', ['-c', boot, top], { input: patched, encoding: 'utf8', env: { ...process.env, ...move, SUDO_USER: sudoUser, ASN_USER: asnUser, ASN_TEST_LOGIN_EXIT: loginExit } })
    const calls = read('calls')
    fs.rmSync(path.join(dir, 'calls'), { force: true })
    return { ...r, calls }
  }
  const unit = () => w.read('units/asn-bridge.service') + w.read('units/asn-bridge.service.d/50-asn-self-update.conf')
  const w = { dir, site, home, lib, run, read, unit, libRel: path.relative(dir, lib) }
  return w
}

const unitLines = text => text.split('\n').filter(l => l.trim() && !l.startsWith('#'))

test('install.sh：兩種架構都一行做完安裝、登入、啟用服務，登入不吃掉腳本本身', { skip }, async () => {
  for (const machine of ['x86_64', 'aarch64']) {
    const w = await world()
    const r = w.run({ machine })
    assert.equal(r.status, 0, r.stderr)
    for (const name of ['asn-bridge', 'asn-cli']) assert.ok(w.read(`${w.libRel}/${name}`).length > 0, name)
    assert.match(r.calls, /bridge login 0\n/)
    assert.match(r.calls, /bridge --help 0\n/)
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
  const want = fs.readFileSync(UNIT_TEMPLATE, 'utf8').replace(/\r\n/g, '\n').replaceAll('<USER>', 'asn').replaceAll('<HOME>', home).replaceAll('<NODE_ID>', 'n-test').replace('/usr/local/bin/asn-bridge', `${w.lib}/asn-bridge`)
  const got = unitLines(written).map(l => l.replace(`:${root}/bin`, ''))
  assert.deepEqual(got, unitLines(want))
})

const selfUpdateLines = w => {
  const guard = `${w.dir.replaceAll('\\', '/')}/guard/guard.sh`
  return [`ExecStart=${w.lib}/asn-bridge run`, `ExecStartPre=-${guard} prestart ${w.lib}`, `ExecStopPost=-${guard} stopped ${w.lib}`, `ExecStopPost=-+${guard} restart ${w.lib} %n`, 'KillMode=process']
}
const sameAsSite = (w, name) => w.read(`${w.libRel}/${name}`) === w.read(`site/9.8.7/${name}_9.8.7_linux_x86_64`)

test('#4271 install.sh：一次裝到服務帳號能自己換檔的位置，服務帶著換回上一版的步驟，不必另跑搬安裝位置的腳本', { skip }, async () => {
  const w = await world()
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.calls, /^sudo sh \S+\/move-install\.sh --from \S+$/m)
  assert.deepEqual(fs.readdirSync(path.join(w.dir, 'dest')), [])
  const unit = w.unit().split('\n')
  for (const line of selfUpdateLines(w)) assert.ok(unit.includes(line), line)
  assert.equal(unit.filter(l => /^ExecStart=./.test(l)).at(-1), `ExecStart=${w.lib}/asn-bridge run`)
  assert.ok(fs.existsSync(path.join(w.dir, 'guard', 'guard.sh')))
  for (const name of ['asn-bridge', 'asn-cli']) {
    assert.ok(sameAsSite(w, name), name)
    assert.equal(fs.readlinkSync(path.join(w.home, '.local', 'bin', name)), path.join(w.lib, name))
  }
  assert.match(r.stdout, /之後可以從手機更新/)
})

test('#4271 install.sh：服務原本跑 /usr/local/bin 那一份時，重跑換的是服務實際在用的那一份並改成能從手機更新', { skip }, async () => {
  const w = await world()
  const template = fs.readFileSync(UNIT_TEMPLATE, 'utf8').replace(/\r\n/g, '\n')
  fs.writeFileSync(path.join(w.dir, 'units', 'asn-bridge.service'), template.replaceAll('<USER>', 'asn').replaceAll('<HOME>', w.home).replaceAll('<NODE_ID>', 'n-old').replace('/usr/local/bin/asn-bridge', `${w.dir}/dest/asn-bridge`))
  for (const name of ['asn-bridge', 'asn-cli']) fs.writeFileSync(path.join(w.dir, 'dest', name), `舊版 ${name}`, { mode: 0o755 })
  fs.mkdirSync(path.join(w.home, '.asn'))
  fs.writeFileSync(path.join(w.home, '.asn', 'n-old.key'), 'OLDKEY')
  fs.writeFileSync(path.join(w.dir, 'active'), '')
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.calls, /bridge login/)
  const unit = w.unit().split('\n')
  for (const line of selfUpdateLines(w)) assert.ok(unit.includes(line), line)
  for (const name of ['asn-bridge', 'asn-cli']) assert.ok(sameAsSite(w, name), name)
  assert.equal(w.read('home/.asn/n-old.key'), 'OLDKEY')
  fs.writeFileSync(path.join(w.lib, 'asn-cli'), '舊版')
  const again = w.run()
  assert.equal(again.status, 0, again.stderr)
  assert.ok(sameAsSite(w, 'asn-cli'))
  assert.match(again.calls, /sudo systemctl restart asn-bridge\.service/)
  assert.doesNotMatch(again.calls, /move-install/)
})

test('install.sh：重跑不重新登入、不覆蓋金鑰、保留原本的服務設定，執行檔沒變就不重新啟動', { skip }, async () => {
  const w = await world()
  const first = w.run()
  assert.equal(first.status, 0, first.stderr)
  assert.doesNotMatch(first.calls, /sudo systemctl restart/)
  fs.writeFileSync(path.join(w.home, '.asn', 'n-test.key'), 'OLDKEY')
  fs.appendFileSync(path.join(w.dir, 'units', 'asn-bridge.service'), '# 手動改過\n')
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.calls, /bridge login|systemctl restart/)
  assert.equal(w.read('home/.asn/n-test.key'), 'OLDKEY')
  assert.match(w.read('units/asn-bridge.service'), /# 手動改過/)
  assert.doesNotMatch(r.calls, /move-install/)
  fs.writeFileSync(path.join(w.lib, 'asn-cli'), '舊版')
  const upgraded = w.run()
  assert.equal(upgraded.status, 0, upgraded.stderr)
  assert.match(upgraded.calls, /sudo systemctl restart asn-bridge\.service/)
  assert.doesNotMatch(upgraded.calls, /move-install/)
  assert.match(w.read(`${w.libRel}/asn-cli`), /asn-cli_9\.8\.7/)
})

const fakeBridge = said => `#!/bin/sh\necho "bridge $1 $(cat | wc -c | tr -d ' ')" >> "$ASN_TEST_DIR/calls"\n[ "$1" != --version ] || echo "${said}"\n`

test('#4298 install.sh：服務在用的那一份比下載站新（例如手機更新到 9.8.10、下載站還是 9.8.7）時，重跑不換檔、不重新啟動，講白話告訴使用者', { skip }, async () => {
  const w = await world()
  assert.equal(w.run().status, 0)
  const newer = fakeBridge('asn-bridge 9.8.10')
  fs.writeFileSync(path.join(w.lib, 'asn-bridge'), newer, { mode: 0o755 })
  fs.writeFileSync(path.join(w.lib, 'asn-cli'), '手機更新過的 asn-cli')
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.calls, /^bridge --version 0$/m)
  assert.equal(w.read(`${w.libRel}/asn-bridge`), newer)
  assert.equal(w.read(`${w.libRel}/asn-cli`), '手機更新過的 asn-cli')
  assert.doesNotMatch(r.calls, /systemctl restart|move-install/)
  assert.match(r.stdout, /服務在用的 asn-bridge 是 9\.8\.10，比下載站的 9\.8\.7 新（可能已經從手機更新過）：保留原本的，不換成下載站的版本，服務也不重新啟動。/)
  assert.doesNotMatch(r.stdout, /已安裝 asn-bridge/)
})

test('#4298 install.sh：服務在用的那一份比下載站舊或讀不出版本時，照樣換成下載站的版本並重新啟動', { skip }, async () => {
  for (const said of ['asn-bridge 9.8.6', 'asn-bridge 9.7.30', '', 'asn-bridge 9..8']) {
    const w = await world()
    assert.equal(w.run().status, 0)
    fs.writeFileSync(path.join(w.lib, 'asn-bridge'), fakeBridge(said), { mode: 0o755 })
    const r = w.run()
    assert.equal(r.status, 0, r.stderr)
    for (const name of ['asn-bridge', 'asn-cli']) assert.ok(sameAsSite(w, name), `${said} ${name}`)
    assert.match(r.calls, /sudo systemctl restart asn-bridge\.service/, said)
    assert.match(r.stdout, /已安裝 asn-bridge 與 asn-cli 9\.8\.7/, said)
    if (!/^asn-bridge 9\.\d+\.\d+$/.test(said)) assert.match(r.stdout, /讀不出 .*asn-bridge 現在的版本，照下載站的 9\.8\.7 換掉/, said)
  }
})

test('#4298 install.sh 比版號照數字比，跟發版腳本的 compareVersions 結果一致', { skip }, () => {
  const text = fs.readFileSync(INSTALL, 'utf8')
  const lib = text.slice(0, text.lastIndexOf('\nmain'))
  const pairs = [['0.3.30', '0.3.9'], ['0.3.9', '0.3.30'], ['0.3.10', '0.3.10'], ['1.0.0', '0.99.99'], ['0.4.0', '0.3.99'], ['0.3.9', '0.3.10'], ['10.0.0', '9.0.0']]
  for (const [a, b] of pairs) {
    const r = spawnSync('sh', ['-c', `${lib}\nnewer_version "$1" "$2"`, 'sh', a, b], { encoding: 'utf8' })
    assert.equal(r.status === 0, compareVersions(a, b) > 0, `${a} 對 ${b}`)
  }
})

test('install.sh：服務已由帳號 asn 裝好時用 bob 重跑，停下、不登入、不換檔、不回報完成', { skip }, async () => {
  for (const who of [{ name: 'bob' }, { uid: '0', asnUser: 'bob' }, { uid: '0', sudoUser: 'bob' }]) {
    const w = await world()
    assert.equal(w.run().status, 0)
    fs.writeFileSync(path.join(w.lib, 'asn-cli'), '舊版')
    const r = w.run(who)
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stderr, /已經用帳號 asn 裝好，這次要用的是 bob/)
    assert.doesNotMatch(r.calls, /bridge login|systemctl|install/)
    assert.doesNotMatch(r.stdout, /完成/)
    assert.equal(w.read(`${w.libRel}/asn-cli`), '舊版')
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
  for (const curlFails of ['latest.json', 'SHA256SUMS', 'move-install.sh', 'asn-cli_']) {
    const w = await world()
    const r = w.run({ curlFails })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /下載不到 .*請檢查網路後重跑/)
    assert.equal(r.calls, '')
    assert.equal(w.read(`${w.libRel}/asn-bridge`), '')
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
    fs.mkdirSync(w.lib, { recursive: true })
    for (const name of ['asn-bridge', 'asn-cli']) fs.writeFileSync(path.join(w.lib, name), `舊版 ${name}`)
    const r = w.run({ failing })
    assert.equal(r.status, 1, r.stdout)
    assert.deepEqual(fs.readdirSync(w.lib).sort(), ['asn-bridge', 'asn-cli'])
    assert.equal(w.read(`${w.libRel}/asn-bridge`), '舊版 asn-bridge')
    assert.equal(w.read(`${w.libRel}/asn-cli`), '舊版 asn-cli')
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

const OTHER_TEMPLATE = fileURLToPath(new URL('../../../deploy/linux-bridge/asn-inbox.service', import.meta.url))

function otherUnit(w, exec, user = 'asn') {
  const text = fs.readFileSync(OTHER_TEMPLATE, 'utf8').replace(/\r\n/g, '\n').replaceAll('<USER>', user).replaceAll('<HOME>', w.home).replaceAll('<NODE_ID>', 'n-inbox')
  fs.writeFileSync(path.join(w.dir, 'units', 'asn-inbox.service'), text.replace('/usr/local/bin/asn-bridge', exec))
  fs.mkdirSync(path.join(w.home, '.asn'), { recursive: true })
  fs.writeFileSync(path.join(w.home, '.asn', 'node'), 'n-inbox')
  fs.writeFileSync(path.join(w.home, '.asn', 'n-inbox.key'), 'INBOXKEY')
}

test('install.sh：收件匣或自動回信服務正在跑時不動服務', { skip }, async () => {
  const w = await world()
  otherUnit(w, `${w.dir}/dest/asn-bridge`)
  const r = w.run({ activeOther: 'asn-inbox.service' })
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.calls, /systemctl enable|systemctl restart/)
  assert.match(r.stdout, /執行檔已換成 9\.8\.7，但 asn-inbox\.service 正在跑/)
})

test('#4299 install.sh：收件匣服務已用 move-install.sh 搬到服務帳號的位置時，重跑換到它在用的那一份，訊息與實際一致', { skip }, async () => {
  const w = await world()
  otherUnit(w, `${w.dir}/dest/asn-bridge`)
  const from = path.join(w.dir, 'old')
  fs.mkdirSync(from)
  fs.writeFileSync(path.join(from, 'asn-bridge'), `${w.read('site/9.8.7/asn-bridge_9.8.7_linux_x86_64')}true\n`)
  fs.writeFileSync(path.join(from, 'asn-cli'), '舊版 asn-cli')
  const moved = w.run({ activeOther: 'asn-inbox.service', script: `sh '${MOVE}' --unit asn-inbox.service --from '${from}' </dev/null\n` })
  assert.equal(moved.status, 0, moved.stderr)
  assert.match(w.read('units/asn-inbox.service.d/50-asn-self-update.conf'), new RegExp(`^ExecStart=${w.lib}/asn-bridge run --inbox$`, 'm'))
  assert.equal(w.read(`${w.libRel}/asn-cli`), '舊版 asn-cli')
  fs.rmSync(path.join(w.dir, 'active'), { force: true })
  const r = w.run({ activeOther: 'asn-inbox.service' })
  assert.equal(r.status, 0, r.stderr)
  for (const name of ['asn-bridge', 'asn-cli']) assert.ok(sameAsSite(w, name), name)
  assert.deepEqual(fs.readdirSync(path.join(w.dir, 'dest')), [])
  assert.doesNotMatch(r.calls, /bridge login|systemctl enable|systemctl restart|move-install/)
  assert.equal(w.read('units/asn-bridge.service'), '')
  assert.ok(r.stdout.includes(`asn-inbox.service 在用的是 ${w.lib} 裡的那一份，已換成 9.8.7；它重新啟動後才會用新版：sudo systemctl restart asn-inbox.service。`), r.stdout)
  assert.doesNotMatch(r.stdout, /執行檔已換成/)
  const again = w.run({ activeOther: 'asn-inbox.service' })
  assert.equal(again.status, 0, again.stderr)
  assert.ok(again.stdout.includes(`asn-inbox.service 在用的是 ${w.lib} 裡的那一份，已經是 9.8.7，沒有換。`), again.stdout)
})

test('#4299 install.sh：收件匣服務跑的不是這次換的那一份時，明講沒換到它、要怎麼做，它在用的檔不動', { skip }, async () => {
  const cases = [
    { exec: w => `${w.dir}/opt/asn-bridge`, who: {}, how: /請先執行 curl -fsSL https:\/\/asnmessenger\.web\.app\/move-install\.sh \| sudo sh -s -- --unit asn-inbox\.service/ },
    { exec: w => `${w.lib}/asn-bridge`, who: { name: 'bob' }, how: /它是帳號 asn 的服務，要換它在用的那一份，請執行 curl -fsSL https:\/\/asnmessenger\.web\.app\/install\.sh \| sudo ASN_USER=asn sh/ },
  ]
  for (const { exec, who, how } of cases) {
    const w = await world()
    const bin = exec(w)
    otherUnit(w, bin)
    fs.mkdirSync(path.dirname(bin), { recursive: true })
    fs.writeFileSync(bin, '原本的 asn-bridge')
    const r = w.run({ activeOther: 'asn-inbox.service', ...who })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(fs.readFileSync(bin, 'utf8'), '原本的 asn-bridge')
    assert.ok(sameAsSite({ ...w, libRel: 'dest' }, 'asn-bridge'))
    assert.ok(r.stdout.includes(`執行檔已裝到 ${w.dir}/dest（9.8.7），但 asn-inbox.service 在用的不是這一份（${bin}），所以它沒有換到新版。`), r.stdout)
    assert.match(r.stdout, how)
    assert.doesNotMatch(r.stdout, /執行檔已換成|重新啟動後才會用新版/)
    assert.doesNotMatch(r.calls, /systemctl enable|systemctl restart/)
  }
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
