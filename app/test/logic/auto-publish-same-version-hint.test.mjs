import test from 'node:test'
import assert from 'node:assert/strict'
import { parseArgs as parseLocal } from '../../../release/local_sign_publish.mjs'
import { sameVersionRerunHint } from '../../../release/same_version_hint.mjs'
import { runOnce, parseArgs as parseAuto } from '../../../release/auto_publish.mjs'
import { STATE, env, row, opts, seededState } from '../helpers/auto-publish-env.mjs'

const aborted = (step, done) => `【發版中止】v0.2.45：卡在第 ${step}（詳見發版機器終端機）。已完成：${done}\n原因：deploy failed`
const MSG = aborted('9 步（firebase 部署）', '0 起手檢查、7 發 Release、8 網站檔推主線')

test('推主線之後才失敗：訊息帶出切回標籤與 --same-version 的指令', () => {
  const h = sameVersionRerunHint({ stdout: MSG, stderr: '', platform: 'desktop', tag: 'v0.2.45' })
  assert.match(h, /git checkout --detach v0\.2\.45/)
  assert.match(h, /--tag v0\.2\.45 --same-version/)
  const later = aborted('10 步（線上核對）', '0 起手檢查、8 網站檔推主線、9 firebase 部署')
  assert.match(sameVersionRerunHint({ stdout: later, platform: 'desktop', tag: 'v0.2.45' }), /--same-version/)
})

test('印出的指令照打：local_sign_publish 認得、群組代號帶進去、--ack 是整條指令', () => {
  const h = sameVersionRerunHint({ stderr: MSG, platform: 'desktop', tag: 'v0.2.45', room: 'rel-room' })
  const run = /node release\/local_sign_publish\.mjs (.*?)，成功後/.exec(h)[1].split(' ')
  const o = parseLocal(run)
  assert.equal(o.error, null)
  assert.deepEqual([o.tag, o.sameVersion, o.room, o.withPlay], ['v0.2.45', true, 'rel-room', 'no'])
  const ack = /node release\/auto_publish\.mjs (--ack \S+)/.exec(h)[1].split(' ')
  assert.equal(parseAuto(ack).error, null)
  assert.equal(ack[1], 'desktop@0.2.45')
  assert.match(sameVersionRerunHint({ stderr: MSG, platform: 'desktop', tag: 'v0.2.45' }), /--room <群組代號>/)
})

test('Linux、卡在推主線之前、只有版本不退那句、標籤格式不對：不給提示', () => {
  assert.equal(sameVersionRerunHint({ stderr: MSG, platform: 'linux', tag: 'linux-v0.2.45' }), '')
  const before = aborted('8 步（網站檔推主線）', '0 起手檢查、7 發 Release')
  for (const stderr of ['別的錯', before, '線上已經是 0.2.45：要重發同一版請加 --same-version', '已完成：8 網站檔推主線']) {
    assert.equal(sameVersionRerunHint({ stderr, platform: 'desktop', tag: 'v0.2.45' }), '', stderr)
  }
  assert.equal(sameVersionRerunHint({ stderr: MSG, platform: 'desktop', tag: 'x; rm' }), '')
})

test('Linux 版已經推了主線才失敗：也不帶電腦版指令', () => {
  const stderr = aborted('8 步（firebase 部署）', '0 起手檢查、6 附加到 Release、7 網站檔推主線')
  for (const tag of ['linux-v0.2.45', 'v0.2.45']) assert.equal(sameVersionRerunHint({ stderr, platform: 'linux', tag }), '', tag)
})

test('自動發佈：子程序回報推主線後失敗，失敗紀錄帶人工指令，且不自己加 --same-version', async () => {
  const done = { 'desktop@0.2.44': { result: 'seeded' }, 'linux@0.2.44': { result: 'seeded' } }
  const e = env({ desktopRows: [row('v0.2.45', 111)], linuxRows: [], files: { [STATE]: JSON.stringify(seededState({ done })) } })
  e.deps.spawn = (bin, args) => { e.calls.spawn.push([bin, args]); return { status: 1, stdout: MSG, stderr: '' } }
  await runOnce({ ...opts, room: 'rel-room' }, e.deps)
  assert.ok(e.calls.spawn.length > 0)
  assert.ok(e.calls.spawn.every(([, a]) => !a.includes('--same-version')))
  const fsMap = e.fsMap
  assert.match(fsMap.get(STATE) + e.calls.posts.join('\n') + e.calls.logs.join('\n'), /--same-version --with-play no --room rel-room/)
})

test('標籤夾帶指令、沒帶 v、後面多字：不給提示；群組代號帶不合法字元：不原樣印出', () => {
  for (const tag of ['v0.2.45; rm', '0.2.45', 'v0.2.45 && x', 'v0.2.45\n', 'v0.2', ' v0.2.45']) assert.equal(sameVersionRerunHint({ stderr: MSG, platform: 'desktop', tag }), '', JSON.stringify(tag))
  for (const room of ['a; rm -rf', 'a b', '$(x)', 'a`b`', 'a|b', 'a&b', '']) {
    const h = sameVersionRerunHint({ stderr: MSG, platform: 'desktop', tag: 'v0.2.45', room })
    assert.match(h, /--room <群組代號>/, JSON.stringify(room))
    assert.ok(!h.includes(room) || room === '', JSON.stringify(room))
  }
})
