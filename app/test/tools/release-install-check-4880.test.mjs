import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, needsOf, permsOf, sorted, secretsOf, envNameOf, textOf, orderProblems } from '../helpers/workflow-model.mjs'
import { JOBS } from '../../../release/notify_status.mjs'

const root = new URL('../../../', import.meta.url)
const RELEASE = '.github/workflows/asn-release.yml'
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const release = read(RELEASE)

const JOB = 'install-check'
const SIGN_JOB = 'desktop-sign'
const NEW_ARG = /install_check_run\.mjs[^\n]*--new "\$GITHUB_WORKSPACE\/installer-in\/ASN_\$\{new_version\}_x64-setup\.exe"/
const NEW_VERSION_ARG = /install_check_run\.mjs[^\n]*--new-version "\$new_version"/

const checkInstallCheck = raw => {
  const { wf, error } = loadWorkflow(raw, RELEASE)
  if (error) return [error]
  const jobs = wf.jobs
  const j = jobs[JOB]
  if (j === undefined) return ['缺 install-check 工作（發版前的安裝檢查）']
  const bad = []
  const t = textOf(j)
  if (needsOf(j).join() !== 'desktop') bad.push(`install-check 的 needs 要剛好是 desktop，現在是 [${needsOf(j).join(', ')}]`)
  if (j['runs-on'] !== 'windows-latest') bad.push('install-check 要跑在 windows-latest')
  if (String(j['timeout-minutes']) !== '20') bad.push(`install-check 的 timeout-minutes 要是 20，現在是 ${j['timeout-minutes']}`)
  if (sorted(permsOf(j) ?? {}) !== 'contents: read') bad.push('install-check 的權限只有 contents: read')
  if (secretsOf(j).length) bad.push(`install-check 不准用 secrets（${secretsOf(j).join('、')}）`)
  if (envNameOf(j) !== null || /^environment\s*:/m.test(t)) bad.push('install-check 不准掛 environment')
  bad.push(...orderProblems(JOB, t, ['actions/checkout@', 'name: asn-installer-unsigned', 'sha256sum -c SHA256SUMS.txt', 'release/install_check_run.mjs']))
  if (!NEW_ARG.test(t)) bad.push('install-check 要檢查這一版的安裝檔：--new 要指到 installer-in 底下這一版的 ASN_<版號>_x64-setup.exe')
  if (!NEW_VERSION_ARG.test(t)) bad.push('install-check 要帶 --new-version "$new_version"（版號從標籤來）')
  if (!/new_version="\$\{TAG#v\}"/.test(t)) bad.push('install-check 的版號要從標籤去掉 v 來')
  if (JSON.stringify(j.strategy?.matrix?.mode) !== '["plain","update"]') bad.push('install-check 兩種升級方式（plain、update）都要檢查')
  if (String(j.strategy?.['fail-fast']) !== 'false') bad.push('install-check 要 fail-fast: false（兩種方式各自跑完，各自報結果）')
  if (!needsOf(jobs[SIGN_JOB]).includes(JOB)) bad.push('沒過就不簽：desktop-sign 要等 install-check')
  if (!needsOf(jobs.notify).includes(JOB)) bad.push('通知要看得到安裝檢查的結果：notify 要等 install-check')
  return bad
}

const mutate = (from, to) => {
  assert.ok(release.includes(from), `找不到要改的那段：${from}`)
  return release.replace(from, to)
}
const SEG = release.slice(release.indexOf(`\n  ${JOB}:\n`), release.indexOf(`\n  ${SIGN_JOB}:\n`))
const inJob = (from, to) => {
  assert.ok(SEG.includes(from), `install-check 區段找不到：${from}`)
  return release.replace(SEG, SEG.replace(from, to))
}
const hit = (src, re) => checkInstallCheck(src).some(m => re.test(m))

test('#4880 install-check：只等 desktop、跑 Windows、無 secrets／environment；核對雜湊後用這一版的安裝檔檢查，plain、update 各一輪；沒過就不簽、通知看得到', () => {
  assert.deepEqual(checkInstallCheck(release), [])
  assert.ok(JOBS.includes(JOB), 'notify_status 的 job 清單要認得 install-check')
})

test('#4880 壞例子：desktop-sign 或 notify 不等 install-check、整個拿掉工作，都會紅', () => {
  assert.ok(hit(mutate('      - attest\n      - install-check\n    runs-on: ubuntu-24.04', '      - attest\n    runs-on: ubuntu-24.04'), /desktop-sign 要等 install-check/))
  assert.ok(hit(mutate('      - attest\n      - install-check\n      - site-draft\n    if: always()', '      - attest\n      - site-draft\n    if: always()'), /notify 要等 install-check/))
  assert.ok(hit(release.replace(SEG, ''), /缺 install-check 工作/))
})

test('#4880 壞例子：install-check 改成別的依賴、換系統、換逾時、改權限，都會紅', () => {
  assert.ok(hit(inJob('    needs: desktop\n', '    needs: guard\n'), /install-check 的 needs 要剛好是 desktop/))
  assert.ok(hit(inJob('    runs-on: windows-latest\n', '    runs-on: ubuntu-24.04\n'), /要跑在 windows-latest/))
  assert.ok(hit(inJob('    timeout-minutes: 20\n', '    timeout-minutes: 60\n'), /timeout-minutes 要是 20/))
  assert.ok(hit(inJob('    permissions:\n      contents: read\n', '    permissions:\n      contents: write\n'), /權限只有 contents: read/))
})

test('#4880 壞例子：install-check 掛 environment、碰 secrets，都會紅', () => {
  assert.ok(hit(inJob('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    environment: release\n'), /不准掛 environment/))
  assert.ok(hit(inJob('          MODE: ${{ matrix.mode }}\n', '          MODE: ${{ matrix.mode }}\n          K: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}\n'), /不准用 secrets/))
})

test('#4880 壞例子：install-check 不核對雜湊、不看這一版的檔、版號不從標籤來，都會紅', () => {
  assert.ok(hit(inJob('      - name: 核對 SHA256SUMS.txt\n        working-directory: installer-in\n        run: |\n          set -euo pipefail\n          sha256sum -c SHA256SUMS.txt\n\n', ''), /缺 sha256sum -c SHA256SUMS\.txt/))
  assert.ok(hit(inJob(' --new "$GITHUB_WORKSPACE/installer-in/ASN_${new_version}_x64-setup.exe" --new-version "$new_version"', ''), /要檢查這一版的安裝檔/))
  assert.ok(hit(inJob(' --new-version "$new_version"', ''), /要帶 --new-version/))
  assert.ok(hit(inJob('          new_version="${TAG#v}"\n', '          new_version="0.0.0"\n'), /版號要從標籤去掉 v 來/))
})

test('#4880 壞例子：install-check 只跑一種升級方式、其中一種紅了就取消另一種，都會紅', () => {
  assert.ok(hit(inJob('        mode: [plain, update]\n', '        mode: [plain]\n'), /兩種升級方式/))
  assert.ok(hit(inJob('      fail-fast: false\n', '      fail-fast: true\n'), /fail-fast: false/))
})
