import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSaveHealth, saveFailText, SAVE_AGAIN_FIRST_MS, SAVE_AGAIN_MS, SAVE_NOW_BUSY_MS } from '../../ui/lib/settings/save-health.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { createNotify } from '../../ui/lib/notice/notify.mjs'

const full = () => Object.assign(new Error('設定檔讀寫失敗，這次沒有存，稍後再試'), { code: 'settings:write' })
function setup() {
  const timers = []
  const disk = { error: null, saved: [] }
  const health = createSaveHealth({ later: (fn, ms) => timers.push({ fn, ms }) })
  const raw = name => ({
    save: async data => { if (disk.error) throw disk.error; disk.saved.push([name, data]); return 'ok' },
    patch: async fields => { if (disk.error) throw disk.error; disk.saved.push([name, fields]); return 'ok' },
  })
  const me = health.watchStore('me', raw('me')), chats = health.watchStore('chats', raw('chats'))
  const tries = []
  health.saveAgain('me', () => { tries.push('me'); void me.patch({ skin: 'line' }).catch(() => {}) })
  health.saveAgain('chats', () => { tries.push('chats'); void chats.save({}).catch(() => {}) })
  const settle = () => new Promise(r => setImmediate(r))
  const tick = async () => { const t = timers.shift(); t.fn(); await settle(); return t.ms }
  return { health, disk, me, chats, timers, tries, tick, settle }
}

test('硬碟滿了：再存一次還是不行才說，空間清出來自己存好就收掉', async () => {
  const s = setup()
  s.disk.error = full()
  await assert.rejects(s.me.patch({ skin: 'line' }), { code: 'settings:write' })
  assert.equal(s.health.st.show, false)
  assert.equal(await s.tick(), SAVE_AGAIN_FIRST_MS)
  assert.equal(s.health.st.show, true)
  s.disk.error = null
  assert.equal(await s.tick(), SAVE_AGAIN_MS)
  assert.equal(s.health.st.show, false)
  assert.deepEqual(s.disk.saved, [['me', { skin: 'line' }]])
  assert.equal(s.timers.length, 0)
})

test('#8264 剛存好又滿了：照第一次的間隔再試一次就說，不等上一輪的 30 秒', async () => {
  const s = setup()
  s.disk.error = full()
  await assert.rejects(s.me.patch({}))
  await s.tick()
  assert.equal(s.health.st.show, true)
  const old = s.timers.shift()
  assert.equal(old.ms, SAVE_AGAIN_MS)
  s.disk.error = null
  await s.me.patch({})
  assert.equal(s.health.st.show, false)
  s.disk.error = full()
  await assert.rejects(s.me.patch({}))
  assert.deepEqual(s.timers.map(t => t.ms), [SAVE_AGAIN_FIRST_MS])
  const before = s.tries.length
  old.fn()
  await s.settle()
  assert.deepEqual([s.tries.length, s.health.st.show, s.timers.length], [before, false, 1])
  await s.tick()
  assert.equal(s.health.st.show, true)
})

test('只卡一下就好的不說', async () => {
  const s = setup()
  s.disk.error = full()
  for (let i = 0; i < 4; i++) await assert.rejects(s.chats.save({}))
  assert.equal(s.timers.length, 1)
  s.disk.error = null
  await s.tick()
  assert.equal(s.health.st.show, false)
  assert.deepEqual(s.tries, ['chats'])
})

test('設定存成了、對話還存不進去，提醒留著', async () => {
  const s = setup()
  s.disk.error = full()
  await assert.rejects(s.me.patch({}))
  await assert.rejects(s.chats.save({}))
  await s.tick()
  s.disk.error = null
  await s.me.patch({})
  assert.equal(s.health.st.show, true)
  await s.chats.save({})
  assert.equal(s.health.st.show, false)
})

test('不是存不進去的錯照舊，不說硬碟滿了', async () => {
  for (const code of ['settings:merge', 'settings:unreadable', 'settings:too_big', 'settings:shape', 'settings:name']) {
    const s = setup()
    s.disk.error = Object.assign(new Error('x'), { code })
    await assert.rejects(s.me.patch({}), { code })
    assert.equal(s.timers.length, 0, code)
    assert.equal(s.health.st.show, false, code)
  }
})

test('按「再存一次」馬上再存，連按只算一次', async () => {
  const s = setup()
  s.disk.error = full()
  await assert.rejects(s.me.patch({}))
  await s.tick()
  s.tries.length = 0
  s.disk.error = null
  s.health.saveNow()
  s.health.saveNow()
  await s.settle()
  assert.deepEqual(s.tries, ['me'])
  assert.equal(s.health.st.show, false)
  const busy = s.timers.find(t => t.ms === SAVE_NOW_BUSY_MS)
  assert.equal(s.health.st.busy, true)
  busy.fn()
  assert.equal(s.health.st.busy, false)
})

test('頂端橫幅真的顯示得出來，字分電腦、手機、網頁', () => {
  const host = createBannerHost({ log: m => assert.fail(m) })
  const { notify } = createNotify({ sinks: { A: bannerSink(host) } })
  notify('store_failed', { text: saveFailText({ desk: true }) }, { onAction() {} })
  assert.match(host.current().text, /這台電腦存不進去，可能是硬碟滿了/)
  assert.equal(host.current().action, '再存一次')
  assert.match(saveFailText(), /這支手機存不進去，可能是空間滿了/)
  assert.match(saveFailText({ web: true }), /網頁版存不進去，可能是空間滿了/)
  assert.ok(MESSAGES.some(m => m.key === 'store_failed' && m.seconds === 0))
})

test('設定和對話兩份存檔都接上，存不成不會變成沒人接的錯', () => {
  const read = f => readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  assert.match(read('startup-prefs.mjs'), /meStore = saveHealth\.watchStore\('me', store\('me'\)\)/)
  assert.match(read('core-roster.mjs'), /store: saveHealth\.watchStore\('chats', store\('chats'\)\)/)
  assert.match(read('core-roster.mjs'), /saveHealth\.saveAgain\('chats', \(\) => core\.flush\(\)\)/)
  assert.match(read('chat-open.mjs'), /patchWithFallback\(meStore, f, [^\n]*\)\)\.catch\(/)
  assert.match(read('chat-open.mjs'), /saveHealth\.saveAgain\('me', \(\) => saveMe\(\)\)/)
  assert.match(read('list.js'), /bindBanner\(watch, 'store_failed'[^\n]*onAction: saveHealth\.saveNow/)
})

test('存成後馬上又存不進去：照樣 5 秒後再存，不等上一次留下的那一輪', async () => {
  const s = setup()
  s.disk.error = full()
  await assert.rejects(s.me.patch({}))
  await s.tick()
  s.disk.error = null
  s.health.saveNow()
  await s.settle()
  assert.equal(s.health.st.show, false)
  s.disk.error = full()
  s.tries.length = 0
  await assert.rejects(s.me.patch({}))
  assert.deepEqual(s.timers.map(t => t.ms), [SAVE_AGAIN_MS, SAVE_NOW_BUSY_MS, SAVE_AGAIN_FIRST_MS])
  await s.tick()
  assert.deepEqual([s.tries.length, s.health.st.show], [0, false])
  await s.tick()
  assert.equal(await s.tick(), SAVE_AGAIN_FIRST_MS)
  assert.deepEqual([s.tries.length, s.health.st.show], [1, true])
})
