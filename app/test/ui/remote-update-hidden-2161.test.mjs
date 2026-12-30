import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'
import { createListPace } from '../../ui/lib/core/paced-query.mjs'

const coreRoster = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const block = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `找得到「${from}」到「${to}」`); return src.slice(a, b + to.length) }

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }

function boot(t, mineNow) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const calls = { status: 0 }
  const screen = { shown: true }
  const rosterScreen = { visible: () => screen.shown }
  const remoteMine = { value: mineNow }
  const code = `${block(coreRoster, 'const remoteFlow', '\n})\n')}\nreturn remoteFlow`
  const env = {
    document: { visibilityState: 'visible' }, createRemoteUpdateFlow, remoteMine, remoteErr: {}, remoteUnread: { value: false }, plainMessage: String, rosterScreen, listPace: createListPace(),
    updateApi: { remoteStatus: async () => { calls.status++; return { nodes: Object.entries(remoteMine.value).map(([id, v]) => ({ id, update: v })) } }, remoteRequest: async () => {} },
  }
  const flow = new Function(...Object.keys(env), code)(...Object.values(env))
  const during = async ms => {
    const before = calls.status
    for (let i = 0; i < ms / 1000; i++) { t.mock.timers.tick(1000); await settle() }
    return calls.status - before
  }
  return { flow, screen, during }
}

test('視窗藏起來且沒有進行中的更新不排下一次；進行中的更新照排', async t => {
  const idle = boot(t, { a: null })
  idle.screen.shown = false
  idle.flow.schedule()
  assert.equal(await idle.during(10 * 60_000), 0, '藏起來又沒有進行中的更新：不查')
  idle.screen.shown = true
  idle.flow.schedule()
  assert.equal(await idle.during(5 * 60_000), 1, '看得到：5 分鐘一次')
})

test('視窗藏起來但有進行中的更新：照 15 秒查', async t => {
  const busy = boot(t, { a: { state: 'pending', detail: '' } })
  busy.screen.shown = false
  busy.flow.schedule()
  assert.ok(await busy.during(60_000) >= 3, '進行中的更新藏起來也照查')
})

test('遠端更新輪詢接線：isHidden 取自 rosterScreen，重排掛 rosterScreen.onVisibility，不再讀網頁可見狀態', () => {
  const flow = block(coreRoster, 'const remoteFlow', '\n})\n')
  assert.ok(flow.includes('isHidden: () => !rosterScreen.visible()'))
  assert.ok(!flow.includes('document.visibilityState'))
  assert.ok(coreRoster.includes('rosterScreen.onVisibility('))
  assert.ok(!coreRoster.includes("addEventListener('visibilitychange'"))
})
