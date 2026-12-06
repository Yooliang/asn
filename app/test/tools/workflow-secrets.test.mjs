// #2770 發版 workflow 守門共用的 secret 寫法判斷（helpers/workflow-secrets.mjs，吃原文、兩條不變量）的測試：
// ① 壞例子（中括號、整包、空白、跨行、小寫名稱、不帶花括號的 if:、註解剝除邊界、字串內結尾符號）要有問題；
// ② 正例（點號大寫、GITHUB_TOKEN、run 字串的 --components=secrets、整行註解、別的 context）不誤紅；
// ③ 真 workflow 全部通過，把壞寫法塞進真的 asn-release-linux.yml 會紅；
// ④ 沒有專屬守門的 workflow 與共用 action，除 secrets.GITHUB_TOKEN 外不准有任何 secrets 字樣；
// ⑤ 五份守門都把原文交給這支，而且自己沒有另寫中括號／整包的判斷。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { secretUsageProblems } from '../helpers/workflow-secrets.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const strip = src => src.split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n')
const LINUX = '.github/workflows/asn-release-linux.yml'
const GUARDS = [
  'app/test/tools/release-linux-workflow-guard.test.mjs',
  'app/test/tools/release-workflow-guard.test.mjs',
  'app/test/tools/release-android-workflow-guard.test.mjs',
  'app/test/rust/release-rehearsal-guard.test.mjs',
  'app/test/logic/site-deploy-workflow-guard.test.mjs',
]
/** 在第一個 steps: 底下插一個新步驟（content 是步驟的 env 那一行） */
const withStep = (text, envLine) => {
  const out = text.replace(/\n {4}steps:\n/, `\n    steps:\n      - name: extra\n        env:\n          ${envLine}\n        run: echo hi\n`)
  assert.notEqual(out, text, '找不到 steps:，測試基準失效')
  return out
}

test('壞例子：中括號、整包、secrets 後面直接結束、空白、跨行、小寫名稱、不帶花括號的 if: 都有問題', () => {
  const cases = [
    "X: ${{ secrets['ASN_PLAY_UPLOAD_JKS'] }}",
    'ALL: ${{ toJSON(secrets) }}',
    'ALL: ${{ secrets }}',
    'X: ${{ secrets .X }}',
    'X: ${{ secrets. X }}',
    "X: ${{\n  secrets['X']\n}}",
    "X: ${{\n  format('{0}', toJSON(secrets))\n}}",
    'X: ${{ secrets.x }}',
    'X: ${{ SECRETS["ASN_X"] }}',
    "if: secrets['X'] != ''",
    'if: toJSON(secrets) != null',
    '      - if: secrets.x',
    'X: ${{ secrets.ASN_X }} ${{ secrets["Y"] }}',
    'name: 描述裡提到 secrets 也算（任何位置的字樣都要合規）',
    'jobs:\n  a:\n    uses: ./x.yml\n    secrets: inherit\n',
  ]
  for (const c of cases) assert.ok(secretUsageProblems(c).length >= 1, c)
})

test('壞例子：回傳的訊息帶出違規片段（跨行也看得到內容）', () => {
  assert.match(secretUsageProblems("a: ${{\n  secrets['ASN_X']\n}}")[0], /secrets\['ASN_X'\]/)
})

test('註解剝除邊界與字串內結尾符號：引號字串裡的井字號、字串裡的結尾符號都不能讓字樣漏掉', () => {
  const cases = [
    'Y: "x #${{ secrets[\'K\'] }}"',
    'Y: "x #${{ secrets.ASN_PLAY_UPLOAD_JKS }}"',
    "Y: ${{ format('}}', secrets['K']) }}",
    "Y: \"${{ format('a #b {0}', secrets['K']) }}\"",
  ]
  for (const c of cases) assert.ok(secretUsageProblems(c).length >= 1, c)
  assert.match(secretUsageProblems(cases[1])[0], /註解剝除吃掉/, '點號加白名單名稱也要紅（剝註解吃掉了字樣）')
})

test('正例：點號加大寫名稱、GITHUB_TOKEN、run 字串的 --components=secrets、整行註解、別的 context 都沒問題', () => {
  const cases = [
    'X: ${{ secrets.ASN_X }}',
    'X: ${{ secrets.GITHUB_TOKEN }}',
    'X: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}',
    "run: dbus-run-session -- sh -ec 'printf asn-ci | gnome-keyring-daemon --unlock --components=secrets >/dev/null'",
    'X: ${{ toJSON(needs) }}',
    'X: ${{ github.run_id }}',
    "if: needs.guard.outputs.auto == 'true'",
    "if: ${{ secrets.ASN_X != '' }}",
    'X: ${{\n  secrets.ASN_X\n}}',
    '# secrets.ASN_X 與 secrets[\'X\'] 只是整行註解\nX: ${{ github.run_id }}',
    '    # toJSON(secrets)\nX: 1',
  ]
  for (const c of cases) assert.deepEqual(secretUsageProblems(c), [], c)
})

test('CRLF 的原文也照判（正規化換行）', () => {
  assert.deepEqual(secretUsageProblems('X: ${{ secrets.ASN_X }}\r\nY: 1\r\n'), [])
  assert.ok(secretUsageProblems("X: ${{ secrets['K'] }}\r\nY: 1\r\n").length >= 1)
})

test('真 workflow：每個 .github/workflows 與 .github/actions 的檔（原文）都沒有問題，而且至少讀到 5 個檔', () => {
  const files = [
    ...fs.readdirSync(new URL('.github/workflows/', root)).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/workflows/${f}`),
    ...fs.readdirSync(new URL('.github/actions/', root), { recursive: true }).map(String).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/actions/${f.replaceAll('\\', '/')}`),
  ]
  assert.ok(files.length >= 5, `只找到 ${files.length} 個檔，規則可能失效`)
  for (const f of files) assert.deepEqual(secretUsageProblems(read(f)), [], f)
})

test('真 workflow 的正例：asn-release-linux.yml 與 asn-linux-build.yml 的 run 字串有 --components=secrets，不誤紅', () => {
  for (const f of [LINUX, '.github/workflows/asn-linux-build.yml']) {
    const s = read(f)
    assert.match(strip(s), /--components=secrets/, f)
    assert.deepEqual(secretUsageProblems(s), [], f)
  }
})

test('把壞寫法塞進真的 asn-release-linux.yml 會有問題（中括號、整包、跨行、新增步驟、註解剝除邊界、字串內結尾符號）', () => {
  const real = read(LINUX)
  const line = '          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}'
  assert.ok(real.includes(line), '找不到簽章步驟的 env 那一行，測試基準失效')
  assert.deepEqual(secretUsageProblems(real), [])
  const bracket = real.replace(line, `${line}\n          X: \${{ secrets['ASN_PLAY_UPLOAD_JKS'] }}`)
  assert.ok(secretUsageProblems(bracket).length >= 1)
  const whole = real.replace(line, `${line}\n          ALL: \${{ toJSON(secrets) }}`)
  assert.ok(secretUsageProblems(whole).length >= 1)
  const multi = real.replace(line, `${line}\n          ALL: \${{\n            toJSON(secrets)\n          }}`)
  assert.ok(secretUsageProblems(multi).length >= 1)
  const jobEnv = real.replace('  linux-sign:', '  linux-sign:\n    env:\n      ALL: ${{ toJSON(secrets) }}')
  assert.notEqual(jobEnv, real)
  assert.ok(secretUsageProblems(jobEnv).length >= 1)
  for (const y of [
    `Y: "x #\${{ secrets['K'] }}"`,
    'Y: "x #${{ secrets.ASN_PLAY_UPLOAD_JKS }}"',
    "Y: ${{ format('}}', secrets['K']) }}",
    "Y: \"${{ format('a #b {0}', secrets['K']) }}\"",
  ]) assert.ok(secretUsageProblems(withStep(real, y)).length >= 1, y)
})

/** 除 secrets.GITHUB_TOKEN 與 --components=secrets 外，不准有任何 secrets 字樣（比「合規」更嚴）；allowed 是放行的名稱寫法 */
const strictProblems = (text, allowed = /^\.GITHUB_TOKEN(?![A-Za-z0-9_])/) => {
  const code = strip(text.replace(/\r\n/g, '\n')).replace(/--components=secrets/g, '--components=')
  const loose = [...code.matchAll(/\bsecrets\b/gi)].filter(m => !allowed.test(code.slice(m.index + m[0].length))).map(m => code.slice(m.index, m.index + 30))
  return [...secretUsageProblems(text), ...loose]
}

test('覆蓋：沒有專屬守門的 workflow 與共用 action，除 secrets.GITHUB_TOKEN 外不准有任何 secrets 字樣；守門負責的檔由守門檔自己讀的檔名算出來', () => {
  const guarded = GUARDS.map(g => {
    const m = [...read(g).matchAll(/^const (?:FILE|RELEASE|REHEARSAL) = '(\.github\/workflows\/[^']+\.yml)'/gm)]
    assert.equal(m.length, 1, `${g} 要剛好有一個 FILE／RELEASE／REHEARSAL 常數指向它守的 workflow`)
    return m[0][1]
  })
  assert.equal(new Set(guarded).size, GUARDS.length, '五份守門守的 workflow 不能重複')
  for (const f of guarded) assert.ok(fs.existsSync(new URL(f, root)), f)
  const all = [
    ...fs.readdirSync(new URL('.github/workflows/', root)).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/workflows/${f}`),
    ...fs.readdirSync(new URL('.github/actions/', root), { recursive: true }).map(String).filter(f => /\.ya?ml$/.test(f)).map(f => `.github/actions/${f.replaceAll('\\', '/')}`),
  ]
  const rest = all.filter(f => !guarded.includes(f))
  assert.ok(rest.length >= 5, `沒有專屬守門的檔只找到 ${rest.length} 個，規則可能失效`)
  assert.ok(rest.includes('.github/actions/asn-node-setup/action.yml'))
  for (const f of rest) assert.deepEqual(strictProblems(read(f)), [], f)
})

test('覆蓋的壞例子：沒有專屬守門的 workflow 塞一個 secrets.X 會紅，secrets.GITHUB_TOKEN 不會', () => {
  const base = read('.github/actions/asn-node-setup/action.yml')
  assert.deepEqual(strictProblems(base), [])
  assert.ok(strictProblems(`${base}\n  X: \${{ secrets.X }}\n`).length >= 1)
  assert.ok(strictProblems(`${base}\n  X: \${{ secrets.ASN_PLAY_UPLOAD_JKS }}\n`).length >= 1)
  assert.deepEqual(strictProblems(`${base}\n  X: \${{ secrets.GITHUB_TOKEN }}\n`), [])
})

/** 在第一個 steps: 底下插一個 run: | 區塊步驟；block 是區塊內容的各行（已含 10 格縮排） */
const withRunBlock = (text, block) => {
  const out = text.replace(/\n {4}steps:\n/, `\n    steps:\n      - name: extra\n        run: |\n${block}\n`)
  assert.notEqual(out, text, '找不到 steps:，測試基準失效')
  return out
}
const REHEARSAL_FILE = /^const REHEARSAL = '(\.github\/workflows\/[^']+\.yml)'/m.exec(read('app/test/rust/release-rehearsal-guard.test.mjs'))[1]
const blockWith = expr => `          cat <<EOF\n          # ${expr}\n          EOF`

test('整行以註解符號開頭的區塊內容：原文逐行的不變量（三種寫法）對片段與真的演練檔都有問題；點號大寫名稱的寫法本函式不管名單', () => {
  for (const expr of ["${{ secrets['K'] }}", '${{ toJSON(secrets) }}']) {
    assert.ok(secretUsageProblems(blockWith(expr)).length >= 1, expr)
    const real = read(REHEARSAL_FILE)
    assert.deepEqual(secretUsageProblems(real), [], '原檔先要沒問題')
    assert.ok(secretUsageProblems(withRunBlock(real, blockWith(expr))).length >= 1, `${REHEARSAL_FILE} ${expr}`)
  }
  // 點號加大寫名稱是合規寫法（哪個名稱能用由各守門的名稱白名單管，這支函式不管）
  assert.deepEqual(secretUsageProblems(blockWith('${{ secrets.ASN_PLAY_UPLOAD_JKS }}')), [])
})

test('整行註解提到表達式：合規寫法沒問題；不合規寫法有問題（保守取捨：寧可誤紅）', () => {
  assert.deepEqual(secretUsageProblems('# ${{ secrets.ASN_X }} 只是說明\nX: 1\n'), [])
  assert.ok(secretUsageProblems("# ${{ secrets['K'] }} 只是說明\nX: 1\n").length >= 1)
  assert.ok(secretUsageProblems('  # 範例 ${{ toJSON(secrets) }}\nX: 1\n').length >= 1)
})

test('跳脫寫法：十六進位的跳脫寫法有問題；真檔 0 處、普通反斜線字串與整行註解沒問題', () => {
  for (const y of ['Y: "\\x73ecrets"', 'Y: "\\u0073ecrets"', 'Y: "\\U00000073ecrets"']) {
    assert.ok(secretUsageProblems(y).some(p => /十六進位跳脫/.test(p)), y)
    assert.ok(secretUsageProblems(withStep(read(LINUX), y)).length >= 1, `塞進真檔 ${y}`)
  }
  assert.deepEqual(secretUsageProblems('Y: "a\\nb"'), [])
  assert.deepEqual(secretUsageProblems('# 說明 "\\x41"\nY: 1\n'), [])
  assert.deepEqual(secretUsageProblems(read(LINUX)), [])
})

test('接線：五份守門都引入這支並把原文（raw）交給它，自己沒有另寫中括號／整包的判斷（名稱白名單 secretsOf 的點號比對保留：那是「名字」不是「寫法」）', () => {
  for (const g of GUARDS) {
    const s = read(g)
    assert.match(s, /import \{ secretUsageProblems \} from '\.\.\/helpers\/workflow-secrets\.mjs'/, `${g} 沒有引入共用判斷`)
    assert.match(s, /secretUsageProblems\(raw\)/, `${g} 要把原文 raw 交給共用判斷`)
    assert.doesNotMatch(s, /secretUsageProblems\((?!raw\))/, `${g} 不准傳別的東西（例如已剝註解的 src）`)
    assert.doesNotMatch(s, /toJSON\(secrets|secrets\\?\[/, `${g} 不准自己另寫中括號／整包的判斷`)
  }
})
