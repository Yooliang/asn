// #2770 發版 workflow 守門共用的 secret 寫法判斷（helpers/workflow-secrets.mjs）的測試：
// ① 壞例子（中括號、整包、secrets 後面直接結束、空白、跨行、小寫名稱、不帶花括號的 if:）要有問題；
// ② 正例（點號大寫、GITHUB_TOKEN、run 字串的 --components=secrets、別的 context）不誤紅；
// ③ 真 workflow 全部通過，把壞寫法塞進真的 asn-release-linux.yml 會紅；
// ④ 五份守門都接了這支，而且自己沒有另寫中括號／整包的判斷。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems } from '../helpers/workflow-secrets.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const strip = src => src.split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n')
const LINUX = '.github/workflows/asn-release-linux.yml'

test('壞例子：中括號、整包、secrets 後面直接結束、點號前後有空白、跨行、小寫名稱、不帶花括號的 if: 都有問題', () => {
  const cases = [
    "X: ${{ secrets['ASN_PLAY_UPLOAD_JKS'] }}",
    'ALL: ${{ toJSON(secrets) }}',
    'ALL: ${{ secrets }}',
    'X: ${{ secrets .X }}',
    'X: ${{ secrets. X }}',
    "X: ${{\n  secrets['X']\n}}",
    'X: ${{\n  format(\'{0}\', toJSON(secrets))\n}}',
    'X: ${{ secrets.x }}',
    'X: ${{ SECRETS["ASN_X"] }}',
    "if: secrets['X'] != ''",
    'if: toJSON(secrets) != null',
    '      - if: secrets.x',
    'X: ${{ secrets.ASN_X }} ${{ secrets["Y"] }}',
  ]
  for (const c of cases) assert.ok(secretUsageProblems(c).length >= 1, c)
})

test('壞例子：回傳的訊息帶出違規片段（跨行也看得到內容）', () => {
  assert.match(secretUsageProblems("a: ${{\n  secrets['ASN_X']\n}}")[0], /secrets\['ASN_X'\]/)
  assert.equal(secretUsageProblems('a: ${{ toJSON(secrets) }}\nb: ${{ toJSON(secrets) }}').length, 1, '同一片段只回一次')
})

test('正例：點號加大寫名稱、GITHUB_TOKEN、run 字串的 --components=secrets、別的 context 都沒問題', () => {
  const cases = [
    'X: ${{ secrets.ASN_X }}',
    'X: ${{ secrets.GITHUB_TOKEN }}',
    'X: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}',
    "run: dbus-run-session -- sh -ec 'printf asn-ci | gnome-keyring-daemon --unlock --components=secrets >/dev/null'",
    'X: ${{ toJSON(needs) }}',
    'X: ${{ github.run_id }}',
    "if: needs.guard.outputs.auto == 'true'",
    'if: ${{ secrets.ASN_X != \'\' }}',
    'X: ${{\n  secrets.ASN_X\n}}',
    'name: secrets 檢查',
    'secrets: inherit',
  ]
  for (const c of cases) assert.deepEqual(secretUsageProblems(c), [], c)
})

test('secrets: inherit 不歸這支管（各守門自己有規則），這裡不回問題', () => {
  assert.deepEqual(secretUsageProblems('jobs:\n  a:\n    uses: ./x.yml\n    secrets: inherit\n'), [])
})

test('真 workflow：每個 .github/workflows 與 .github/actions 的檔（去註解後）都沒有問題，而且至少讀到 5 個檔', () => {
  const files = [
    ...fs.readdirSync(new URL('.github/workflows/', root)).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/workflows/${f}`),
    ...fs.readdirSync(new URL('.github/actions/', root), { recursive: true }).map(String).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/actions/${f.replaceAll('\\', '/')}`),
  ]
  assert.ok(files.length >= 5, `只找到 ${files.length} 個檔，規則可能失效`)
  for (const f of files) assert.deepEqual(secretUsageProblems(strip(read(f))), [], f)
})

test('真 workflow 的正例：asn-release-linux.yml 與 asn-linux-build.yml 的 run 字串有 --components=secrets，不誤紅', () => {
  for (const f of [LINUX, '.github/workflows/asn-linux-build.yml']) {
    const s = strip(read(f))
    assert.match(s, /--components=secrets/, f)
    assert.deepEqual(secretUsageProblems(s), [], f)
  }
})

test('把壞寫法塞進真的 asn-release-linux.yml 會有問題（中括號、整包、新增步驟、沒有 environment 的 job）', () => {
  const real = strip(read(LINUX))
  const line = '          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}'
  assert.ok(real.includes(line), '找不到簽章步驟的 env 那一行，測試基準失效')
  assert.deepEqual(secretUsageProblems(real), [])
  const bracket = real.replace(line, `${line}\n          X: \${{ secrets['ASN_PLAY_UPLOAD_JKS'] }}`)
  assert.equal(secretUsageProblems(bracket).length, 1)
  const whole = real.replace(line, `${line}\n          ALL: \${{ toJSON(secrets) }}`)
  assert.equal(secretUsageProblems(whole).length, 1)
  const multi = real.replace(line, `${line}\n          ALL: \${{\n            toJSON(secrets)\n          }}`)
  assert.equal(secretUsageProblems(multi).length, 1)
  const extraStep = real.replace('  linux-sign:', '  linux-sign:\n    env:\n      ALL: ${{ toJSON(secrets) }}')
  assert.notEqual(extraStep, real)
  assert.equal(secretUsageProblems(extraStep).length, 1)
})

test('接線：五份守門都引入並呼叫 secretUsageProblems，自己沒有另寫中括號／整包的判斷（名稱白名單的點號比對 secretsOf 等保留：那是「名字」不是「寫法」）', () => {
  const guards = [
    'app/test/tools/release-linux-workflow-guard.test.mjs',
    'app/test/tools/release-workflow-guard.test.mjs',
    'app/test/tools/release-android-workflow-guard.test.mjs',
    'app/test/rust/release-rehearsal-guard.test.mjs',
    'app/test/logic/site-deploy-workflow-guard.test.mjs',
  ]
  for (const g of guards) {
    const s = read(g)
    assert.match(s, /import \{ secretUsageProblems \} from '\.\.\/helpers\/workflow-secrets\.mjs'/, `${g} 沒有引入共用判斷`)
    assert.ok(s.split('secretUsageProblems').length - 1 >= 2, `${g} 引入了卻沒有呼叫`)
    assert.doesNotMatch(s, /toJSON\(secrets|secrets\\?\[/, `${g} 不准自己另寫中括號／整包的判斷`)
  }
})
