import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { jobsOf, stepsOf } from '../helpers/workflow-model.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const script = path.join(root, 'ci/check-appimage.sh')
const IMS = ['ibus', 'fcitx5']
const SOUND = ['coreelements', 'app', 'playback', 'audioconvert', 'audioresample', 'autodetect', 'pulseaudio', 'wavparse', 'audioparsers', 'mpg123']

const appDir = (t, { cached = IMS, files = IMS, sound = SOUND, scanner = true } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-im-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const mods = path.join(dir, 'usr/lib/gtk-3.0/3.0.0/immodules')
  fs.mkdirSync(mods, { recursive: true })
  for (const im of files) fs.writeFileSync(path.join(mods, `im-${im}.so`), '')
  fs.writeFileSync(path.join(mods, '../immodules.cache'), cached.map(im => `"im-${im}.so" \n"${im}" "${im}" "" "" "zh:*" \n`).join('\n'))
  const gst = path.join(dir, 'usr/lib/gstreamer-1.0'), helper = path.join(dir, 'usr/lib/gstreamer1.0/gstreamer-1.0')
  for (const d of [gst, helper]) fs.mkdirSync(d, { recursive: true })
  for (const p of sound) fs.writeFileSync(path.join(gst, `libgst${p}.so`), '')
  if (scanner) fs.writeFileSync(path.join(helper, 'gst-plugin-scanner'), '', { mode: 0o755 })
  return dir
}
const check = dir => spawnSync('bash', [script, dir], { encoding: 'utf8' })

test('安裝檔裡 ibus、fcitx5 都有才過；少檔案、少登記都會紅，並說少了哪一個', { skip: process.platform === 'win32' }, t => {
  assert.equal(check(appDir(t, { cached: IMS, files: IMS })).status, 0)
  const noFile = check(appDir(t, { cached: IMS, files: ['ibus'] }))
  assert.equal(noFile.status, 1)
  assert.match(noFile.stderr, /fcitx5/)
  assert.doesNotMatch(noFile.stderr, /ibus 的/)
  const noCache = check(appDir(t, { cached: ['fcitx5', 'xim'], files: IMS }))
  assert.equal(noCache.status, 1)
  assert.match(noCache.stderr, /ibus/)
})

test('安裝檔裡播聲音要用的外掛少任何一個都會紅，載外掛的小程式不在也會紅（#7682）', { skip: process.platform === 'win32' }, t => {
  assert.equal(check(appDir(t)).status, 0)
  for (const p of SOUND) {
    const r = check(appDir(t, { sound: SOUND.filter(x => x !== p) }))
    assert.equal(r.status, 1, p)
    assert.ok(r.stderr.includes(`libgst${p}.so`), p)
  }
  assert.equal(check(appDir(t, { scanner: false })).status, 1)
})

test('打包時把播放外掛一起放進 AppImage（#7682）', () => {
  const conf = JSON.parse(fs.readFileSync(path.join(root, 'app/src-tauri/tauri.conf.json'), 'utf8'))
  assert.equal(conf.bundle.linux.appimage.bundleMediaFramework, true)
})

test('打包機的清單裝了這些模組和外掛', () => {
  const pkgs = fs.readFileSync(path.join(root, 'ci/apt-build-packages.txt'), 'utf8').split(/\r?\n/)
  assert.ok(pkgs.includes('ibus-gtk3'))
  assert.ok(pkgs.includes('fcitx5-frontend-gtk3'))
  assert.ok(pkgs.includes('gstreamer1.0-plugins-base'))
  assert.ok(pkgs.includes('gstreamer1.0-plugins-good'))
})

test('平常建置和發版，打完包的下一步就檢查', () => {
  for (const [name, job] of [['asn-linux-build.yml', 'build'], ['asn-release-linux.yml', 'linux']]) {
    const steps = stepsOf(jobsOf(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'))[job])
    const built = steps.findIndex(s => /retry-external\.sh.* npm run build -- --verbose$/m.test(s.run ?? ''))
    assert.ok(built >= 0, name)
    assert.match(steps[built + 1].run, /ci\/check-appimage\.sh/, name)
  }
})

test('給使用者的安裝檔在 Ubuntu 22.04 打包，打完查 glibc 不超過 2.35（#7717）', () => {
  const job = jobsOf(fs.readFileSync(path.join(root, '.github/workflows/asn-release-linux.yml'), 'utf8')).linux
  assert.equal(job['runs-on'], 'ubuntu-22.04')
  const run = stepsOf(job).map(s => s.run ?? '').find(r => r.includes('ci/check-appimage.sh'))
  assert.match(run.trim(), /ASN\.AppDir 2\.35$/)
})

test('安裝檔裡的程式庫要的 glibc 比 Ubuntu 22.04 新就會紅（#7717）', { skip: process.platform !== 'linux' }, t => {
  const dir = appDir(t), bin = path.join(dir, 'fake'), lib = path.join(dir, 'usr/lib/libnew.so')
  fs.mkdirSync(bin)
  fs.writeFileSync(lib, '')
  const run = (need, ...max) => {
    fs.writeFileSync(path.join(bin, 'objdump'), `#!/bin/sh\ncase "$2" in *libnew.so) echo '0 DF *UND* 0 (GLIBC_2.2.5) a'; echo '0 ${need} b';; esac\n`, { mode: 0o755 })
    return spawnSync('bash', [script, dir, ...max], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  }
  assert.equal(run('DF *UND* 0 (GLIBC_2.35)', '2.35').status, 0)
  assert.equal(run(' w   DF *UND* 0 (GLIBC_2.39)', '2.35').status, 0, '可有可無的符號不算')
  assert.equal(run('DF *UND* 0 (GLIBC_2.38)').status, 0, '主線的試打包沒給上限，不查')
  const r = run('DF *UND* 0 (GLIBC_2.38)', '2.35')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /usr\/lib\/libnew\.so 需要 glibc 2\.38/)
})
