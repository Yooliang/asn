import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { shellConfirm } from '../../ui/shells/android-confirm.mjs'
import { confirmWithToken } from '../../ui/lib/mobile/mobile-confirm.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const JAVA_THROW = 'Java exception was raised during method invocation'
const TOKEN = 'ab'.repeat(32)

const shellWin = methods => {
  const win = {}
  bindShellEvents(win, createEventHub())
  win.AsnAndroid = methods(win)
  return win
}

test('#5136 外殼本人確認的方法丟例外：回 cancel，原文寫進 log（方法名與例外），不再吞掉', async () => {
  const lines = []
  const win = shellWin(() => ({ confirmViewer: () => { throw new Error(JAVA_THROW) } }))
  assert.equal(await shellConfirm(win, 50, 'confirmViewer', undefined, { log: m => lines.push(m) }), 'cancel')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /confirmViewer/)
  assert.ok(lines[0].includes(`Error: ${JAVA_THROW}`), lines[0])
})

test('#5136 外殼丟的不是例外物件也記得到，照樣回 cancel', async () => {
  const lines = []
  const win = shellWin(() => ({ confirmWithToken: () => { throw 'boom' } }))
  assert.equal(await shellConfirm(win, 50, 'confirmWithToken', TOKEN, { log: m => lines.push(m) }), 'cancel')
  assert.match(lines[0], /confirmWithToken.*boom/)
})

test('#5136 lib 的 confirmWithToken 經 shells 帶憑證給外殼，外殼回 ok 才是 ok', async () => {
  const got = []
  const win = shellWin(w => ({ confirmWithToken: (id, token) => { got.push(token); queueMicrotask(() => w.__asnConfirmViewer(id, 'ok')) } }))
  assert.equal(await confirmWithToken(TOKEN, win, 200), 'ok')
  assert.deepEqual(got, [TOKEN])
  assert.equal(await confirmWithToken('不是憑證', win, 200), 'cancel')
  assert.deepEqual(got, [TOKEN], '格式不對就不叫外殼')
})

test('#5136 本人確認碰外殼的那段只在 shells：lib 那支只剩呼叫', () => {
  const lib = fs.readFileSync(path.join(root, 'ui/lib/mobile/mobile-confirm.mjs'), 'utf8')
  assert.doesNotMatch(lib, /AsnAndroid|onShellEvent|shell:confirm/)
  assert.match(lib, /from '\.\.\/\.\.\/shells\/android-confirm\.mjs'/)
})

test('#5136 shells 只肯叫本人確認的兩個外殼方法，別的名字不碰外殼、回 cancel', async () => {
  const lines = []
  let touched = 0
  const win = shellWin(() => ({ relaunch: () => { touched++ }, confirmViewer: () => { touched++ } }))
  assert.equal(await shellConfirm(win, 50, 'relaunch', undefined, { log: m => lines.push(m) }), 'cancel')
  assert.equal(touched, 0)
  assert.match(lines[0], /relaunch/)
})
