import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir } from '../helpers/tmp-dir.mjs'
import { connect, launchBrowser } from '../smoke/lib/cdp-lib.mjs'

const withFakeSocket = async run => {
  const real = globalThis.WebSocket
  let ws
  globalThis.WebSocket = class { constructor() { ws = this; this.sent = [] } send(text) { this.sent.push(JSON.parse(text)) } close() { this.onclose?.() } }
  try {
    const opening = connect('ws://127.0.0.1:1/x')
    ws.onopen()
    await run(await opening, ws)
  } finally { globalThis.WebSocket = real }
}

test('#9307 瀏覽器中途不見：等著的和之後送的指令都立刻回錯，不會一直等到檢查逾時', { timeout: 5000 }, () => withFakeSocket(async (cdp, ws) => {
  const answered = cdp.send('Page.enable')
  ws.onmessage({ data: JSON.stringify({ id: ws.sent[0].id, result: { ok: 1 } }) })
  assert.deepEqual(await answered, { ok: 1 })
  assert.equal(cdp.alive(), true)
  const waiting = cdp.send('Page.captureScreenshot')
  ws.onclose()
  await assert.rejects(waiting, /偵錯連線斷了/)
  assert.equal(cdp.alive(), false)
  await assert.rejects(cdp.send('Page.enable'), /偵錯連線斷了/)
}))

test('#9307 瀏覽器往錯誤輸出寫一大堆字：要一直收走，不然它寫滿就停住，畫面檢查卡到逾時', { skip: process.platform === 'win32' && '假瀏覽器用 #! 開頭的腳本，Windows 開不起來', timeout: 20000 }, async () => {
  const dir = tmpDir('asn-noisy-browser-')
  const browserPath = path.join(dir, 'browser.mjs'), profile = path.join(dir, 'profile')
  fs.mkdirSync(profile)
  fs.writeFileSync(browserPath, `#!${process.execPath}
import fs from 'node:fs'
for (let i = 0; i < 40; i++) fs.writeSync(2, 'x'.repeat(10000))
fs.writeFileSync(${JSON.stringify(path.join(profile, 'DevToolsActivePort'))}, '1234\\n/devtools/browser/x\\n')
setInterval(() => {}, 1000)
`, { mode: 0o755 })
  const { child, ready } = launchBrowser({ browserPath, profile, fatal: assert.fail })
  try { assert.deepEqual(await ready, { port: '1234', wsPath: '/devtools/browser/x' }) } finally { child.kill('SIGKILL') }
})
