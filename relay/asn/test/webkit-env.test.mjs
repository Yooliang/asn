// scripts/webkit-env.mjs：Linux 上跑 WebKit 時帶的兩個環境變數（run-tests.mjs 與 shot.mjs 共用，#2479 清債）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { webkitEnv } from '../scripts/webkit-env.mjs'

test('webkitEnv：Linux 回兩個變數（順序與改前 run-tests、shot 寫的一樣），其他平台回空物件', () => {
  assert.equal(JSON.stringify(webkitEnv('linux')), JSON.stringify({ WEBKIT_DISABLE_COMPOSITING_MODE: '1', WEBKIT_DISABLE_DMABUF_RENDERER: '1' }))
  assert.deepEqual(webkitEnv('win32'), {})
  assert.deepEqual(webkitEnv('darwin'), {})
  assert.deepEqual(webkitEnv(), process.platform === 'linux' ? webkitEnv('linux') : {}, '預設看目前平台')
})

test('run-tests.mjs 與 shot.mjs 都用它，不再各寫一份', () => {
  for (const f of ['run-tests.mjs', 'shot.mjs']) {
    const src = fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8')
    assert.match(src, /Object\.assign\(env, webkitEnv\(\)\)/, f)
    assert.doesNotMatch(src, /WEBKIT_DISABLE/, `${f} 不該自己寫環境變數名`)
  }
})
