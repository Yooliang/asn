import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BASELINE, BASELINE_WINDOWS, TARGETS, assertCanWrite, baselineText, compareCounts, parseCargoJson, platformNote, readBaseline, reportLines, targetOf } from '../../../ci/rust-dead-code.mjs'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = path.join(APP, '..')
const SCRIPT = path.join(REPO, 'ci/rust-dead-code.mjs')
const readLf = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const FIXTURE = path.join(APP, 'test/tools/fixtures-5246/cargo-dead-code-windows.jsonl')
const WIN = parseCargoJson(readLf(FIXTURE))
const SCRIPT_RS = 'src/launch/local/script.rs'
const BINARY_RS = 'src/shell/login_phone/binary.rs'
const jobOf = (wf, name) => wf.split(new RegExp(`^  ${name}:$`, 'm'))[1]?.split(/^  [a-z][a-z0-9-]*:$/m)[0]

test('#5246 Windows 才編進來的死碼（建 Windows 視窗腳本那四支、只給 Unix 用的權限檢查）Linux 基準守不到', () => {
  const onlyWin = compareCounts(readBaseline().warnings, WIN).worse.map(x => `${x.file} ${x.item}`)
  for (const k of ['build_window_script', 'build_window_script_env', 'window_launcher_args', 'window_launcher_args_env']) assert.ok(onlyWin.includes(`${SCRIPT_RS} ${k}`), `${k} 在 Linux 上不是死碼，只有 Windows 會報`)
  assert.ok(onlyWin.some(x => x.startsWith(BINARY_RS)), 'binary.rs 的 Unix 權限檢查在 Windows 上沒人呼叫')
})

test('#5246 Windows 上 cargo 給的位置用反斜線，算出來跟正斜線一樣', () => {
  const back = readLf(FIXTURE).replaceAll('"file_name": "src/launch/local/script.rs"', '"file_name": "src\\\\launch\\\\local\\\\script.rs"')
  assert.ok(back.includes('src\\\\launch'))
  assert.deepEqual(parseCargoJson(back), WIN)
})

test('#5246 把 Windows 才有的死碼加回去，Windows 那一路會紅，訊息講要刪掉', () => {
  const more = structuredClone(WIN)
  more[SCRIPT_RS].build_window_script += 1
  const r = compareCounts(WIN, more)
  assert.deepEqual(r.worse, [{ file: SCRIPT_RS, item: 'build_window_script', base: 1, now: 2 }])
  assert.match(reportLines('warnings', r, 'windows').join('\n'), /新的 Rust 死碼[\s\S]*請刪掉/)
})

test('#5246 Windows 那一路少了要縮基準時，提示在 Windows 上跑帶 --platform windows 的指令', () => {
  const lines = reportLines('warnings', { worse: [], better: [{ file: SCRIPT_RS, item: 'build_window_script', base: 1, now: 0 }] }, 'windows').join('\n')
  assert.match(lines, /請在 Windows 上、app 資料夾裡執行 node \.\.\/ci\/rust-dead-code\.mjs --platform windows --update/)
  assert.doesNotMatch(lines, /在 Linux 上/)
})

test('#5246 Windows 基準只記警告：關掉死碼的屬性跟平台無關，留給 Linux 那份守；基準裡的檔都還在', () => {
  const raw = JSON.parse(readLf(BASELINE_WINDOWS))
  assert.deepEqual(Object.keys(raw).sort(), ['note', 'warnings'])
  assert.equal(readLf(BASELINE_WINDOWS), baselineText(readBaseline(BASELINE_WINDOWS), 'windows'), '基準檔的格式要跟腳本寫出來的一樣')
  assert.equal(readLf(BASELINE), baselineText(readBaseline()), 'Linux 基準的格式沒變')
  assert.ok(Object.keys(JSON.parse(readLf(BASELINE))).includes('allows'))
  for (const f of Object.keys(raw.warnings)) assert.ok(fs.existsSync(path.join(APP, 'src-tauri', f)), `Windows 基準裡的 ${f} 不存在：搬檔、改名或刪檔後請在 Windows 的 app 資料夾執行 ${TARGETS.windows.update}`)
})

test('#5246 Windows 基準檔只准刪不准加：必須是 PR base（或本機 origin/main）上那份的子集（還沒有時略過）', t => {
  const { ref, skip } = resolveBaseRef(APP)
  if (skip) { t.skip(skip); return }
  const rel = path.relative(REPO, BASELINE_WINDOWS).split(path.sep).join('/')
  if (!existsAt(APP, ref, rel)) { t.skip(`${ref} 上還沒有 Windows 基準檔（第一次加入）`); return }
  assert.deepEqual(compareCounts(JSON.parse(showAt(APP, ref, rel)).warnings, readBaseline(BASELINE_WINDOWS).warnings).worse, [], 'Windows 基準只准減少：新的死碼請刪掉，不要放進基準')
})

test('#5246 平台參數：只認 linux 與 windows；不寫預設是 linux；更新基準要在同一個系統上，或指定讀哪份輸出', () => {
  assert.equal(targetOf(undefined), 'linux')
  assert.equal(targetOf('windows'), 'windows')
  assert.throws(() => targetOf('macos'), /只認 linux、windows/)
  assert.doesNotThrow(() => assertCanWrite('win32', 'windows', null))
  assert.doesNotThrow(() => assertCanWrite('linux', 'linux', null))
  assert.throws(() => assertCanWrite('linux', 'windows', null), /請在 Windows 上更新基準/)
  assert.throws(() => assertCanWrite('darwin', 'linux', null), /請在 Linux 上更新基準/)
  assert.doesNotThrow(() => assertCanWrite('linux', 'windows', '/tmp/out.json'))
})

test('#5246 在 Windows 上檢查 Windows 不提醒平台不同；在別的系統檢查 Windows 才提醒', () => {
  assert.equal(platformNote('win32', null, 'windows'), null)
  assert.match(platformNote('linux', null, 'windows'), /不是 Windows.*不要照著刪/)
  assert.match(platformNote('win32', null), /不是 Linux/)
})

test('#5246 實際跑腳本：--platform windows 讀交叉編譯量到的 Windows 輸出，只比警告、不比屬性，少了就紅並提示縮 Windows 基準', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--platform', 'windows', '--from', FIXTURE], { cwd: APP, encoding: 'utf8' })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stdout, /^Windows：死碼警告 \d+ 處（基準 \d+）；讀 /)
  assert.doesNotMatch(r.stdout + r.stderr, /關閉屬性/)
  assert.match(r.stderr, /請在 Windows 上、app 資料夾裡執行 node \.\.\/ci\/rust-dead-code\.mjs --platform windows --update/)
  const bad = spawnSync(process.execPath, [SCRIPT, '--platform', 'macos', '--from', FIXTURE], { cwd: APP, encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /只認 linux、windows/)
  const empty = spawnSync(process.execPath, [SCRIPT, '--from', FIXTURE, '--platform'], { cwd: APP, encoding: 'utf8' })
  assert.equal(empty.status, 1)
  assert.match(empty.stderr, /只認 linux、windows，沒有「」/)
})

test('#5246 CI 的 windows-check 工作在測試之後跑 Windows 棘輪，前面的步驟紅了照樣跑，Node 版本跟別的工作一樣固定', () => {
  const wf = readLf(path.join(REPO, '.github/workflows/asn-linux-build.yml'))
  const job = jobOf(wf, 'windows-check')
  assert.ok(job, '找不到 windows-check 工作')
  const step = job.indexOf("      - name: Rust 死碼棘輪（Windows）\n        if: ${{ !cancelled() }}\n        working-directory: app\n        run: node ../ci/rust-dead-code.mjs --platform windows\n")
  assert.ok(step >= 0, 'windows-check 沒有 Windows 死碼棘輪這一步，或前面紅了就不跑')
  assert.ok(job.lastIndexOf('run: cargo test --locked') < step, '棘輪放在測試後面，紅了也不會擋掉 Windows 測試')
  const node = job.indexOf("      - uses: actions/setup-node@")
  assert.ok(node >= 0 && node < step, '跑棘輪前要先固定 Node 版本')
  assert.match(job.slice(node, step), /if: \$\{\{ !cancelled\(\) \}\}\n\s+with:\n\s+node-version: '22'\n/)
})

test('#5246 只改棘輪腳本或 Windows 基準的 PR 也會跑 windows-check', () => {
  const wf = readLf(path.join(REPO, '.github/workflows/asn-linux-build.yml'))
  const line = wf.split('\n').find(l => /then win=true; fi\s*$/.test(l))
  assert.ok(line, '找不到 scope 決定 windows 的那一行')
  const re = new RegExp(line.match(/grep -Eq '([^']+)'; then win=true/)[1])
  for (const f of ['ci/rust-dead-code.mjs', 'app/test/golden/rust-dead-code-baseline-windows.json', 'app/src-tauri/src/lib.rs']) assert.ok(re.test(f), `${f} 改了要跑 windows-check`)
  assert.ok(!re.test('app/test/golden/rust-dead-code-baseline.json'), 'Linux 基準跟 Windows 無關')
})
