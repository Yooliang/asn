// scripts/release-files.mjs（發版腳本共用的讀檔步驟）與 release-lib 的 parseReleaseFlags、release-android-lib 的 makePushWarner（#2479 清債）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { consistentVersion, readChangelog, readVersion, requireSmokeGate, siteUpdateDir } from '../scripts/release-files.mjs'
import { parseArgs, parseReleaseFlags } from '../scripts/release-lib.mjs'
import { makePushWarner, parseAndroidArgs } from '../scripts/release-android-lib.mjs'

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const tmpRoot = (pkgVersion, confVersion, changelog) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-release-files-'))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: pkgVersion }))
  fs.mkdirSync(path.join(root, 'src-tauri'))
  fs.writeFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), JSON.stringify({ version: confVersion }))
  if (changelog !== undefined) fs.writeFileSync(path.join(root, 'CHANGELOG.md'), changelog)
  return root
}

test('readVersion／consistentVersion：兩處版本一致回版本號，不一致呼叫 fail 並寫出兩邊的版本', () => {
  const ok = tmpRoot('1.2.3', '1.2.3')
  const bad = tmpRoot('1.2.3', '1.2.4')
  try {
    assert.equal(readVersion(ok), '1.2.3')
    const failed = []
    assert.equal(consistentVersion(ok, m => failed.push(m)), '1.2.3')
    assert.deepEqual(failed, [])
    consistentVersion(bad, m => failed.push(m))
    assert.deepEqual(failed, ['package.json（1.2.3）與 tauri.conf.json（1.2.4）版本不一致'])
  } finally { fs.rmSync(ok, { recursive: true, force: true }); fs.rmSync(bad, { recursive: true, force: true }) }
})

test('readChangelog：有檔回全文、沒檔回空字串；siteUpdateDir 在 relay/asn 往上兩層的 site/public/update', () => {
  const withLog = tmpRoot('1.0.0', '1.0.0', '## 1.0.0\n- 好\n')
  const without = tmpRoot('1.0.0', '1.0.0')
  try {
    assert.equal(readChangelog(withLog), '## 1.0.0\n- 好\n')
    assert.equal(readChangelog(without), '')
  } finally { fs.rmSync(withLog, { recursive: true, force: true }); fs.rmSync(without, { recursive: true, force: true }) }
  assert.equal(siteUpdateDir(path.join('a', 'b', 'c')), path.join('a', 'site', 'public', 'update'))
})

test('requireSmokeGate：關卡本體真的呼叫 smokeGate、沒過才 fail；訊息帶不帶 --skip-smoke 提示由 canSkip 決定', () => {
  const src = read('scripts/release-files.mjs')
  assert.match(src, /export const requireSmokeGate = [\s\S]{0,200}if \(!smokeGate\(\{ root, skip \}\)\.ok\) fail\(/)
  const failed = []
  // 這裡不跑真的冒煙測試：skip＝true 時關卡直接放行（印警告），不呼叫 fail
  const warn = console.warn, log = console.log
  console.warn = () => {}; console.log = () => {}
  try { requireSmokeGate({ root: process.cwd(), skip: true, fail: m => failed.push(m) }) } finally { console.warn = warn; console.log = log }
  assert.deepEqual(failed, [])
  assert.ok(src.includes('啟動冒煙測試沒過（用 npm run smoke:ui 重現${canSkip ? \'；確定要略過可加 --skip-smoke\' : \'\'}）'))
})

test('parseReleaseFlags：電腦版收四個旗標、安卓版只收 --dry-run／--notes，其餘一律「不認得的參數」', () => {
  assert.deepEqual(parseArgs([]), { dryRun: false, noBump: false, notes: '', printNotes: false })
  assert.deepEqual(parseArgs(['--dry-run', '--no-bump', '--print-notes', '--notes', 'a b']), { dryRun: true, noBump: true, notes: 'a b', printNotes: true })
  assert.equal(parseArgs(['--notes=x=y']).notes, 'x=y')
  assert.deepEqual(parseAndroidArgs([]), { notes: '', dryRun: false })
  assert.deepEqual(parseAndroidArgs(['--dry-run', '--notes=說明']), { notes: '說明', dryRun: true })
  for (const bad of [['--no-bump'], ['--print-notes'], ['--nope'], ['--dry-run=1'], ['x']]) assert.throws(() => parseAndroidArgs(bad), /不認得的參數/, bad.join(' '))
  assert.throws(() => parseArgs(['--nope']), /不認得的參數：--nope/)
  assert.throws(() => parseArgs(['--notes']), /--notes 後面要接說明文字/)
  assert.throws(() => parseReleaseFlags(['--notes'], ['--dry-run', '--notes']), /--notes 後面要接說明文字/)
})

test('makePushWarner：沒有 google-services.json 每次呼叫都印同一句警告，有檔就不印', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-push-'))
  const lines = []
  const warn = console.warn
  console.warn = m => lines.push(m)
  try {
    const none = makePushWarner(root)
    none(); none()
    assert.equal(lines.length, 2)
    assert.ok(lines[0].includes('不含推播') && lines[0] === lines[1])
    fs.mkdirSync(path.join(root, 'src-tauri', 'gen', 'android', 'app'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src-tauri', 'gen', 'android', 'app', 'google-services.json'), '{}')
    makePushWarner(root)()
    assert.equal(lines.length, 2)
  } finally { console.warn = warn; fs.rmSync(root, { recursive: true, force: true }) }
})
