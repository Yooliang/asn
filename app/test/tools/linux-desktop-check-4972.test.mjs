import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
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
