import test from 'node:test'
import assert from 'node:assert/strict'
import { skipReason, SKIP_WINDOWS } from '../helpers/install-sh-world.mjs'

test('install.sh 這批測試：Windows 一律略過，就算打包機有 Git 附的 sh', () => {
  assert.equal(skipReason('win32', true), SKIP_WINDOWS)
  assert.equal(skipReason('win32', false), SKIP_WINDOWS)
  assert.equal(typeof skipReason('win32', true), 'string')
})

test('install.sh 這批測試：Linux 與 macOS 有 sh 就照跑，沒有 sh 才略過', () => {
  for (const p of ['linux', 'darwin']) {
    assert.equal(skipReason(p, true), false)
    assert.equal(typeof skipReason(p, false), 'string')
  }
})
