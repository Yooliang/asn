// #3584：電腦版推主線後部署失敗，CI 已把新版推上線；重跑要 --same-version 並切回標籤。自動發佈不自己重發，失敗訊息要寫出人工指令。
import test from 'node:test'
import assert from 'node:assert/strict'
import { sameVersionRerunHint } from '../../../release/same_version_hint.mjs'
import { runOnce } from '../../../release/auto_publish.mjs'
import { STATE, env, row, opts, seededState } from '../helpers/auto-publish-env.mjs'

const MSG = '線上已經是 0.2.45：要重發同一版請加 --same-version'

test('電腦版遇到「線上已是同版」：訊息帶出切回標籤與 --same-version 的指令', () => {
  const h = sameVersionRerunHint({ stdout: '', stderr: MSG, platform: 'desktop', tag: 'v0.2.45' })
  assert.match(h, /git checkout --detach v0\.2\.45/)
  assert.match(h, /--tag v0\.2\.45 --same-version/)
})

test('Linux、沒有這句話、標籤格式不對：不給提示', () => {
  assert.equal(sameVersionRerunHint({ stderr: MSG, platform: 'linux', tag: 'linux-v0.2.45' }), '')
  assert.equal(sameVersionRerunHint({ stderr: '別的錯', platform: 'desktop', tag: 'v0.2.45' }), '')
  assert.equal(sameVersionRerunHint({ stderr: MSG, platform: 'desktop', tag: 'x; rm' }), '')
})

test('自動發佈：子程序失敗並印出這句話，失敗紀錄帶人工指令，且不自己加 --same-version', async () => {
  const done = { 'desktop@0.2.44': { result: 'seeded' }, 'linux@0.2.44': { result: 'seeded' } }
  const e = env({ desktopRows: [row('v0.2.45', 111)], linuxRows: [], files: { [STATE]: JSON.stringify(seededState({ done })) } })
  e.deps.spawn = (bin, args) => { e.calls.spawn.push([bin, args]); return { status: 1, stdout: '', stderr: MSG } }
  await runOnce(opts, e.deps)
  assert.ok(e.calls.spawn.length > 0)
  assert.ok(e.calls.spawn.every(([, a]) => !a.includes('--same-version')))
  const fsMap = e.fsMap
  assert.match(fsMap.get(STATE) + e.calls.posts.join('\n') + e.calls.logs.join('\n'), /git checkout --detach v0\.2\.45/)
})
