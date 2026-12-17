import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { ancestry, fakeClaudeScript, parentOf } from '../../../build/linux-desktop-check.mjs'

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
