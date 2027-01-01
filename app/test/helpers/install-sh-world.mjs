import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pickReleases, buildSite } from '../../../release/download_site.mjs'
import { headlessNames } from '../../../release/linux_latest_lib.mjs'
import { tmpDir } from './tmp-dir.mjs'

export const INSTALL = fileURLToPath(new URL('../../../site_official/public/install.sh', import.meta.url))
export const MOVE = fileURLToPath(new URL('../../../site_official/public/move-install.sh', import.meta.url))
export const hex = b => crypto.createHash('sha256').update(b).digest('hex')
export const tmp = () => tmpDir('asn-dl-')

export function signer() {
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

export function releasesOf(versions, key, content = name => `內容 ${name}`) {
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

export const hasSh = spawnSync('sh', ['-c', 'command -v sha256sum'], { encoding: 'utf8' }).status === 0
export const SKIP_WINDOWS = '這批測試模擬 Linux 安裝，只在 Linux、macOS 跑'
export const skipReason = (platform, shFound) => (platform === 'win32' ? SKIP_WINDOWS : !shFound && '找不到 sh 與 sha256sum')
export const skip = skipReason(process.platform, hasSh)

export const BRIDGE = `#!/bin/sh
echo "bridge $1 $(cat | wc -c | tr -d ' ')" >> "$ASN_TEST_DIR/calls"
[ "$1" != --help ] || echo "selfcheck \${ASN_TEST_HELP:-login --cloud --no-wait}"
[ "$1" != --help ] || [ -z "\${ASN_TEST_HELP_EXIT:-}" ] || exit "$ASN_TEST_HELP_EXIT"
[ "$1" != --version ] || echo "asn-bridge 9.8.7"
if [ "$1" = login ]; then
  mkdir -p "$3"
  printf 'n-test' > "$3/node"
  echo NEWKEY > "$3/n-test.key"
  exit "\${ASN_TEST_LOGIN_EXIT:-0}"
fi
`

export async function world() {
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

  const run = ({ os: osName = 'Linux', machine = 'x86_64', uid = '1000', name = 'asn', sudoUser = '', asnUser = '', env = {}, systemd = true, activeOther = '', blankExecStart = '', oldSystemd = false, loginExit = '0', curlFails = '', failing = {}, script = fs.readFileSync(INSTALL, 'utf8') } = {}) => {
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
  cat) [ -f "$u" ] || exit 1; for f in "$u" "$u.d"/*.conf; do [ ! -f "$f" ] || { echo "# $f"; cat "$f"; echo; }; done; exit 0 ;;
  show) case "$3" in
      --property=FragmentPath) [ ! -f "$u" ] || echo "$u" ;;
      --property=User) sed -n 's/^User=//p' "$u" ;;
      --property=OOMPolicy) [ ! -f "$ASN_TEST_DIR/loaded/$n" ] || ${oldSystemd ? ':' : 'echo stop'} ;;
      --property=Restart) both | sed -n 's/^Restart=//p' | tail -n 1 ;;
      --property=ExecStart) [ "$n" != "${blankExecStart || 'none'}" ] || exit 0; l=$(both | sed -n 's/^ExecStart=\(\/[^ ]* run.*\)$/\1/p' | tail -n 1); [ -z "$l" ] || echo "{ path=$(echo "$l" | cut -d' ' -f1) ; argv[]=$l ; ignore_errors=no ; pid=0 }" ;;
      --property=ExecStartPre) both | sed -n 's/^ExecStartPre=-\(.*\)$/{ path=guard ; argv[]=\1 ; ignore_errors=yes }/p' ;;
      *) sed -n 's/^Environment=//p' "$u" | tr '\n' ' '; echo ;;
    esac
    exit 0 ;;
  enable | restart) : > "$ASN_TEST_DIR/active" ;;
  daemon-reload) for f in "$ASN_TEST_DIR"/units/*.service; do [ ! -f "$f" ] || : > "$ASN_TEST_DIR/loaded/$(basename "$f")"; done ;;
esac
echo "systemctl $*" >> "$ASN_TEST_DIR/calls"`)
    for (const tool of ['install', 'mv']) {
      fs.rmSync(path.join(bin, tool), { force: true })
      if (failing[tool]) stub(tool, `case "$*" in *${failing[tool]}*) exit 1 ;; esac\nPATH=/usr/bin:/bin exec ${tool} "$@"`)
    }
    stub('curl', (curlFails ? `for a; do case "$a" in *${curlFails}*) echo "curl: (22) 404" >&2; exit 22 ;; esac; done; ` : '') + 'for a; do [ "$prev" = -o ] && out=$a; prev=$a; url=$a; done; cp "$ASN_TEST_DIR/site/${url#https://*/}" "$out"')
    const patched = script.replace('system_dir=/usr/local/bin\n', 'system_dir=$ASN_TEST_DIR/dest\n').replace('unit_dir=/etc/systemd/system\n', 'unit_dir=$ASN_TEST_DIR/units\n')
    const boot = 'cd "$0" && ASN_TEST_DIR=$(pwd) && export ASN_TEST_DIR && mkdir -p loaded && for f in units/*.service; do [ ! -f "$f" ] || : > "loaded/$(basename "$f")"; done && PATH="$ASN_TEST_DIR/bin:$PATH" && export PATH && sh'
    const top = dir.replaceAll('\\', '/')
    const move = { ASN_MOVE_TEST: '1', ASN_MOVE_SYSTEMCTL: `${top}/bin/systemctl`, ASN_MOVE_UNIT_DIR: `${top}/units`, ASN_MOVE_LIB_DIR: `${top}/guard`, ASN_MOVE_HOME: `${top}/home`, ASN_MOVE_SETTLE: '0' }
    const r = spawnSync('sh', ['-c', boot, top], { input: patched, encoding: 'utf8', env: { ...process.env, ...move, SUDO_USER: sudoUser, ASN_USER: asnUser, ASN_TEST_LOGIN_EXIT: loginExit, ...env } })
    const calls = read('calls')
    fs.rmSync(path.join(dir, 'calls'), { force: true })
    return { ...r, calls }
  }
  const unit = () => w.read('units/asn-bridge.service') + w.read('units/asn-bridge.service.d/50-asn-self-update.conf')
  const w = { dir, site, home, lib, run, read, unit, libRel: path.relative(dir, lib) }
  return w
}

export const sameAsSite = (w, name) => w.read(`${w.libRel}/${name}`) === w.read(`site/9.8.7/${name}_9.8.7_linux_x86_64`)
