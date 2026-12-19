import { test } from 'node:test'
import assert from 'node:assert/strict'
import { srcModule } from '../helpers/rs-module.mjs'

test('#4385 網頁登入三指令都在 Rust 兩份指令清單裡', () => {
  const lib = srcModule('lib.rs')
  for (const c of ['relay_device_web_sessions', 'relay_device_web_logout', 'relay_device_web_logout_all']) {
    assert.equal((lib.match(new RegExp(`[ ,]${c}[,\\n]`, 'g')) ?? []).length, 2, `${c} 電腦與手機各一份清單`)
  }
})
