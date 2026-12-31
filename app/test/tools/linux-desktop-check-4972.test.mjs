import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import { ancestry, fakeClaudeScript, parentOf, sessionOf, inkRatio } from '../../../build/linux-desktop-check.mjs'

test('父程序鏈照 /proc 的 stat 往上走，名字裡有括號和空白也不會認錯', () => {
  assert.equal(parentOf('42 (a ) b) S 7 42 42 0'), 7)
  const stats = { 30: '30 (claude) S 20 0', 20: '20 (sh) S 10 0', 10: '10 (wezterm-mux-ser) S 0 0' }
  assert.deepEqual(ancestry(30, p => stats[p], p => `/x/${p}`), [{ pid: 30, exe: '/x/30' }, { pid: 20, exe: '/x/20' }, { pid: 10, exe: '/x/10' }])
})

test('假的 claude 只回版本；其他背景呼叫直接結束、不留紀錄', { skip: process.platform === 'win32' && '要有 /bin/sh' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asnci-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'claude')
  fs.writeFileSync(file, fakeClaudeScript(dir), { mode: 0o755 })
  const go = args => spawnSync('/bin/sh', [file, ...args], { encoding: 'utf8', timeout: 10_000 })
  assert.match(go(['--version']).stdout, /Claude Code/)
  for (const args of [['plugin', 'list'], ['-p', '/usage'], ['--dangerously-skip-permissions', '-n', 'ci-mate']]) assert.equal(go(args).status, 0, args.join(' '))
  assert.deepEqual(fs.readdirSync(dir), ['claude'])
})

test('開夥伴之前先照使用者的走法把工作資料夾加進允許清單', () => {
  const src = fs.readFileSync(new URL('../../../build/linux-desktop-check.mjs', import.meta.url), 'utf8')
  const add = src.indexOf("invoke('launch_prefs_set'"), launch = src.indexOf("invoke('partner_launch_local'")
  assert.ok(add > 0 && add < launch)
  assert.match(src, /cwdAllow: \[\.\.\.\(prefs\?\.cwdAllow \?\? \[\]\), work\]/)
})

test('終端服務是 ASN 的子程序沒關係，要看的是它有自己的工作階段', () => {
  assert.equal(sessionOf('42 (a ) b) S 7 40 39 0'), 39)
  const src = fs.readFileSync(new URL('../../../build/linux-desktop-check.mjs', import.meta.url), 'utf8')
  assert.match(src, /assert\.equal\(sidOf\(mux\.pid\), mux\.pid/)
  assert.doesNotMatch(src, /夥伴還掛在 ASN 本身底下/)
})

const png = (width, height, ink) => {
  const chunk = (type, body) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    return Buffer.concat([head, body, Buffer.alloc(4)])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const rows = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(width * 4, 200)
    if (y < ink) row.fill(20)
    for (let i = row.length - 1; i >= 4; i--) row[i] -= row[i - 4]
    rows.push(Buffer.from([1]), row)
  }
  return Buffer.concat([Buffer.alloc(8), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

test('整片同一個顏色的截圖認得出來，有內容的認得出來', () => {
  assert.equal(inkRatio(png(40, 100, 0)), 0)
  assert.equal(inkRatio(png(40, 100, 25)), 0.25)
  const src = fs.readFileSync(new URL('../../../build/linux-desktop-check.mjs', import.meta.url), 'utf8')
  assert.match(src, /inkRatio\(png\) > 0\.01/)
  assert.match(src, /await painted\(\)\n    await sleep\(1500\)\n    await shot\('after-reattach'\)/)
})

test('#9306 相依套件換了，主線會先編一次存快取，之後的 PR 才有得用', () => {
  const raw = fs.readFileSync(new URL('../../../.github/workflows/asn-linux-desktop-check.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const problems = src => {
    const { on, jobs } = loadWorkflow(src).wf
    const cache = stepsOf(jobs['desktop-check']).find(s => String(s.uses).startsWith('Swatinem/rust-cache@'))
    const out = []
    if (String(on.push?.branches) !== 'main') out.push('只有主線推上去才存快取')
    for (const f of ['app/src-tauri/Cargo.lock', 'app/src-tauri/Cargo.toml', '.github/workflows/asn-linux-desktop-check.yml']) if (!on.push?.paths?.includes(f)) out.push(`改了 ${f} 要重存快取`)
    if (jobs['desktop-check']['runs-on'] !== 'ubuntu-24.04') out.push('存快取的主線和讀快取的 PR 要在同一種機器：資料夾位置不同就讀不到')
    if (String(cache?.with?.['cache-on-failure']) !== 'true') out.push('後面的實跑紅了，編好的相依套件還是要存')
    if (cache?.with?.['save-if'] !== "${{ github.ref == 'refs/heads/main' }}") out.push('主線那一次要真的存')
    return out
  }
  assert.deepEqual(problems(raw), [])
  assert.ok(problems(raw.replace(/  push:\n[\s\S]*?(?=  pull_request:)/, '')).length > 0, '主線不跑就永遠存不進去')
  assert.ok(problems(raw.replace("save-if: ${{ github.ref == 'refs/heads/main' }}", 'save-if: false')).length > 0)
  assert.ok(problems(raw.replace('    runs-on: ubuntu-24.04\n', "    runs-on: ${{ vars.X && 'x' || 'ubuntu-24.04' }}\n")).some(p => /同一種機器/.test(p)))
  assert.ok(problems(raw.replace('          cache-on-failure: true\n', '')).some(p => /還是要存/.test(p)))
})
