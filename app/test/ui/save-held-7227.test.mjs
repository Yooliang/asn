import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { makeSettingsApi, makeStore } from '../../ui/lib/core/tauri.mjs'
import { loadMovedMe } from '../../ui/lib/mobile/legacy-phone-prefs.mjs'
import { trailingThrottle } from '../../ui/lib/chat/session.mjs'
import { patchWithFallback, UNREADABLE_WAIT_MS } from '../../ui/lib/settings/settings-save.mjs'
import { createSaveHealth, saveFailText, SAVE_AGAIN_FIRST_MS, SAVE_AGAIN_MS } from '../../ui/lib/settings/save-health.mjs'
import { LOAD_TRIES, isHeldStore } from '../../ui/lib/settings/settings-load.mjs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { createNotify } from '../../ui/lib/notice/notify.mjs'

const err = (code, text) => Object.assign(new Error(text), { code })
const HELD = () => err('settings:unreadable', '設定檔暫時讀不到（可能被其他程式占用），這次沒有存，稍後再試')
const FULL = () => err('settings:write', '設定檔寫入失敗，這次沒有存，稍後再試')
const SAVED = { skin: 'line', closeTo: 'quit', uiScale: 1.2 }

function clock() {
  let t = 0
  let left = []
  const set = (fn, ms) => { const one = { at: t + ms, fn }; left.push(one); return one }
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }
  return {
    set,
    clear: one => { left = left.filter(x => x !== one) },
    settle,
    async run(ms) {
      const end = t + ms
      await settle()
      for (;;) {
        const next = left.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        left = left.filter(x => x !== next)
        t = next.at
        next.fn()
        await settle()
      }
      t = end
    },
  }
}

async function world({ block = null } = {}) {
  const c = clock()
  const disk = { me: JSON.stringify(SAVED), chats: '{}', me_err: block, chats_err: null, writes: [] }
  const call = async (cmd, { name, text, patch }) => {
    const bad = disk[`${name}_err`]
    if (bad && (cmd !== 'store_load' || bad().code === 'settings:unreadable')) throw bad()
    if (cmd === 'store_load') return disk[name]
    disk.writes.push([cmd, name])
    disk[name] = cmd === 'store_save' ? text : JSON.stringify({ ...JSON.parse(disk[name]), ...patch })
  }
  const api = makeSettingsApi(call)
  const health = createSaveHealth({ later: c.set })
  const meStore = health.watchStore('me', makeStore('me', api)), chats = health.watchStore('chats', makeStore('chats', api))
  const savedMe = await loadMovedMe(meStore, { warn: () => {}, wait: async () => {} })
  const prefs = { skin: savedMe.skin ?? 'aero', closeTo: savedMe.closeTo ?? 'tray' }
  const wait = ms => new Promise(r => c.set(r, ms))
  const saveMe = trailingThrottle(() => { void patchWithFallback(meStore, { ...prefs }, () => ({ ...savedMe, ...prefs }), { wait, warn: () => {} }).catch(() => {}) }, 600, { set: c.set, clear: c.clear })
  const saveChats = () => chats.save({ friends: ['阿明'] }).catch(() => {})
  health.saveAgain('me', () => saveMe())
  health.saveAgain('chats', () => void saveChats())
  const text = opts => (health.st.show ? saveFailText({ desk: true, ...opts, ...health.st }) : '')
  return { c, disk, health, meStore, prefs, saveMe, saveChats, text, file: () => JSON.parse(disk.me) }
}

test('#7227 設定檔一直被別的程式占用：上方說還沒存起來，不說硬碟滿了；放開後不用按，自己存好、那行收掉', async () => {
  const w = await world()
  w.disk.me_err = HELD
  w.prefs.skin = 'flat'
  w.saveMe()
  await w.c.run(10_000)
  assert.match(w.text(), /改的設定還沒存起來，檔案被別的程式占用/)
  assert.doesNotMatch(w.text(), /滿/)
  assert.deepEqual(w.file(), SAVED)
  w.disk.me_err = null
  await w.c.run(SAVE_AGAIN_MS + 5000)
  assert.deepEqual(w.file(), { ...SAVED, skin: 'flat' })
  assert.equal(w.text(), '')
})

for (const ms of [2000, 6000]) test(`#7227 設定檔只被占用 ${ms / 1000} 秒：自己存好，從頭到尾不吵人`, async () => {
  const w = await world()
  w.disk.me_err = HELD
  w.prefs.skin = 'flat'
  w.saveMe()
  for (let t = 0; t < 20_000; t += 100) {
    if (t === ms) w.disk.me_err = null
    await w.c.run(100)
    assert.equal(w.health.st.show, false, `${t} 毫秒`)
  }
  assert.deepEqual(w.file(), { ...SAVED, skin: 'flat' })
})

test('#7227 被占用時關掉視窗：還沒存的那份馬上再存一次，不等下一輪', async () => {
  const w = await world()
  w.disk.me_err = HELD
  w.prefs.skin = 'flat'
  w.saveMe()
  await w.c.run(10_000)
  w.disk.me_err = null
  w.health.saveAll()
  w.saveMe.flush()
  await w.c.settle()
  assert.deepEqual(w.file(), { ...SAVED, skin: 'flat' })
  const src = readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.match(src, /addEventListener\('pagehide', \(\) => \{ saveHealth\.saveAll\(\); saveMe\.flush\(\) \}\)/)
})

test('#7227 占用時一直改、一直再存，都只補改過的欄位：不退回整份存，畫面沒帶到的舊設定還在', async () => {
  const w = await world()
  w.disk.me_err = HELD
  for (const skin of ['flat', 'bubble', 'aero']) { w.prefs.skin = skin; w.saveMe(); await w.c.run(4000) }
  w.health.saveNow()
  await w.c.run(4000)
  w.disk.me_err = null
  await w.c.run(SAVE_AGAIN_MS + 5000)
  assert.ok(w.disk.writes.length > 0)
  assert.ok(w.disk.writes.every(([cmd]) => cmd === 'settings_patch'))
  assert.deepEqual(w.file(), { ...SAVED, skin: 'aero' })
})

test('#7227 開起來就讀不到舊設定：畫面用的是預設值，之後檔案放開、再改、關視窗都不寫回去，原檔一字不動', async () => {
  const w = await world({ block: HELD })
  assert.equal(isHeldStore(w.meStore), true)
  assert.ok(LOAD_TRIES > 1)
  assert.deepEqual(w.prefs, { skin: 'aero', closeTo: 'tray' })
  w.saveMe()
  await w.c.run(UNREADABLE_WAIT_MS + 1000)
  w.disk.me_err = null
  w.prefs.skin = 'flat'
  w.saveMe()
  await w.c.run(2 * SAVE_AGAIN_MS)
  w.health.saveNow()
  w.health.saveAll()
  w.saveMe.flush()
  await w.c.run(SAVE_AGAIN_MS)
  assert.equal(w.disk.me, JSON.stringify(SAVED))
  assert.deepEqual(w.disk.writes, [])
  assert.equal(w.health.st.show, false)
})

test('#7227 只有對話存不進去：說的是對話，不說設定會不見；兩樣都存不進去就兩樣都說', async () => {
  const w = await world()
  w.disk.chats_err = FULL
  await w.saveChats()
  await w.c.run(SAVE_AGAIN_FIRST_MS)
  assert.match(w.text(), /硬碟滿了。最近的對話下次打開 ASN 要重新讀/)
  assert.doesNotMatch(w.text(), /設定/)
  w.disk.me_err = FULL
  w.saveMe()
  await w.c.run(2 * SAVE_AGAIN_MS)
  assert.match(w.text(), /硬碟滿了。改的設定下次打開 ASN 會不見，最近的對話要重新讀/)
  w.disk.chats_err = null
  await w.saveChats()
  assert.match(w.text(), /改的設定下次打開 ASN 會不見；/)
  assert.doesNotMatch(w.text(), /對話/)
})

test('#7227 設定檔被占用、對話碰到硬碟滿了：先說硬碟滿了，兩樣都講到', async () => {
  const w = await world()
  w.disk.me_err = HELD
  w.disk.chats_err = FULL
  w.saveMe()
  await w.saveChats()
  await w.c.run(10_000)
  assert.match(w.text(), /硬碟滿了。改的設定[^；]*對話/)
  w.disk.chats_err = null
  await w.saveChats()
  assert.match(w.text(), /檔案被別的程式占用/)
})

test('#7227 頂端那一行說得出占用；手機和網頁不說「別的程式占用」', () => {
  const host = createBannerHost({ log: m => assert.fail(m) })
  const { notify } = createNotify({ sinks: { A: bannerSink(host) } })
  notify('store_failed', { text: saveFailText({ desk: true, held: true }) }, { onAction() {} })
  assert.match(host.current().text, /檔案被別的程式占用/)
  for (const o of [{}, { web: true }]) assert.match(saveFailText({ ...o, held: true }), /^改的設定還沒存起來，檔案暫時讀不到/)
  const src = readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.match(src, /bindBanner\(watch, 'store_failed'[^\n]*names: saveHealth\.st\.names, held: saveHealth\.st\.held/)
})
