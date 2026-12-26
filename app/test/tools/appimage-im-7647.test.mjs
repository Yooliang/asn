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

const appDir = (t, { cached, files }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-im-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const mods = path.join(dir, 'usr/lib/gtk-3.0/3.0.0/immodules')
  fs.mkdirSync(mods, { recursive: true })
  for (const im of files) fs.writeFileSync(path.join(mods, `im-${im}.so`), '')
  fs.writeFileSync(path.join(mods, '../immodules.cache'), cached.map(im => `"im-${im}.so" \n"${im}" "${im}" "" "" "zh:*" \n`).join('\n'))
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

test('打包機的清單裝了這兩個模組', () => {
  const pkgs = fs.readFileSync(path.join(root, 'ci/apt-build-packages.txt'), 'utf8').split(/\r?\n/)
  assert.ok(pkgs.includes('ibus-gtk3'))
  assert.ok(pkgs.includes('fcitx5-frontend-gtk3'))
})

test('平常建置和發版，打完包的下一步就檢查', () => {
  for (const [name, job] of [['asn-linux-build.yml', 'build'], ['asn-release-linux.yml', 'linux']]) {
    const steps = stepsOf(jobsOf(fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8'))[job])
    const built = steps.findIndex(s => /retry-external\.sh.* npm run build -- --verbose$/m.test(s.run ?? ''))
    assert.ok(built >= 0, name)
    assert.match(steps[built + 1].run, /ci\/check-appimage\.sh/, name)
  }
})
