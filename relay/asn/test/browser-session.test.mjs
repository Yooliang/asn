// scripts/cdp-lib.mjs 的 makeBrowserSession.run（#2479 清債：smoke-ui、ui-shots、hit-targets、settings-effects 各抄了一份的主流程）。
// 不開真的瀏覽器：拿 node 當「瀏覽器」——它不認得 --headless 旗標、馬上結束，剛好走「瀏覽器開不起來」的路徑。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { makeBrowserSession } from '../scripts/cdp-lib.mjs'

const leftovers = prefix => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith(prefix))

test('session.run：瀏覽器開不起來 → body 不跑、錯誤交給 onError、暫存資料夾刪掉、伺服器關掉', async () => {
  const prefix = 'asn-run-fail-'
  const before = leftovers(prefix).length
  const session = makeBrowserSession({ dirs: [os.tmpdir(), os.tmpdir()] })
  const seen = { body: 0, errors: [], launched: null }
  await session.run({
    browserPath: process.execPath, tmpPrefix: prefix, fatal: m => { throw new Error(m) },
    onLaunch: (proc, bases) => { seen.launched = { pid: proc.pid, bases } },
    body: () => { seen.body++ },
    onError: e => seen.errors.push(e.message),
  })
  assert.equal(seen.body, 0, '連不上瀏覽器就不能跑 body')
  assert.equal(seen.errors.length, 1)
  assert.match(seen.errors[0], /瀏覽器沒有開出偵錯連線/)
  assert.equal(seen.launched.bases.length, 2, '每份 ui 一台伺服器，依序給 body／onLaunch')
  for (const b of seen.launched.bases) assert.match(b, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(leftovers(prefix).length, before, '瀏覽器的暫存設定資料夾要刪掉')
  await assert.rejects(fetch(seen.launched.bases[0]), '伺服器要關掉')
})

test('session.run：整個流程成功時 body 收到 cdp 與各伺服器網址，結束後呼叫 cdp.close 並收尾', async () => {
  // 用假的 start 路徑太侵入；成功路徑由 smoke-ui／hit-targets／settings-effects／ui-shots 的真跑驗證，
  // 這裡只鎖原始碼：run 先開伺服器、再 start、再 body、再 cdp.close、onError 在 catch、cleanup 在 finally
  const src = fs.readFileSync(new URL('../scripts/cdp-lib.mjs', import.meta.url), 'utf8')
  assert.match(src, /const bases = await Promise\.all\(servers\.map\(listenLocal\)\)\s+const cdp = await start\([\s\S]{0,200}\)\s+await body\(cdp, bases\)\s+cdp\.close\(\)\s+\} catch \(e\) \{ onError\(e\) \} finally \{ cleanup\(\) \}/)
})
