import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSettingsApi, makeStore, makeVoiceApi } from '../../ui/lib/core/tauri.mjs'
import { BROWSER_NOTIFY_KEY, createBrowserNotify } from '../../ui/lib/notice/browser-notify.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { notifyFromSaved, notifyWith } from '../../ui/lib/settings/prefs.mjs'
import { patchWithFallback } from '../../ui/lib/settings/settings-save.mjs'
import { rememberSaved } from '../../ui/lib/settings/settings-changed.mjs'
import { SKIN_KEY, applySkin } from '../../ui/lib/settings/skin.mjs'
import { normalizeCfg, saveVoicePatch, shouldAutoSpeak } from '../../ui/lib/voice/voice-prefs.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createNotifySync, onOtherTabPrefs } from '../../ui/lib/web/web-prefs.mjs'
import { WEB_STORE_KEY } from '../../ui/lib/web/web-save-limit.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const Allowed = Object.assign(function () {}, { permission: 'granted', requestPermission: async () => 'granted' })
const settle = () => new Promise(r => setTimeout(r, 0))
const msg = { kind: 'msg', sound: 'msg', toast: true, friend: { id: 'A', nick: '甲' }, line: '晚上開會' }

function browser() {
  const disk = new Map(), tabs = []
  let open = true
  const missed = []
  const storageOf = me => ({
    getItem: k => disk.get(k) ?? null,
    setItem: (k, v) => {
      if (disk.get(k) === String(v)) return
      disk.set(k, String(v))
      const e = { key: k, newValue: String(v) }
      for (const t of tabs) if (t !== me) { if (open) setTimeout(() => t.heard(e)); else missed.push(e) }
    },
  })
  const tab = async () => {
    const me = { heard: () => {} }
    tabs.push(me)
    const storage = storageOf(me), host = createWebHost({ storage })
    const store = makeStore('me', makeSettingsApi(host.invoke)), voiceApi = makeVoiceApi(host.invoke)
    const saved = await store.load()
    rememberSaved(store, saved ?? {})
    const notify = { value: notifyFromSaved(saved) }, skin = { value: applySkin(saved?.skin, { doc: null, storage }) }
    const voiceCfg = normalizeCfg(await voiceApi.cfgGet())
    const browserNotify = createBrowserNotify({ N: () => Allowed, storage })
    const notifySync = createNotifySync({ store, prefs: notify })
    const lines = []
    me.heard = onOtherTabPrefs({ notifySync, browserNotify, skin, voiceCfg, loadVoice: voiceApi.cfgGet, log: (...a) => lines.push(a.join(' ')) })
    const save = () => patchWithFallback(store, { notify: notify.value, skin: skin.value })
    const flip = async (key, on) => { await notifySync.catchUp(); notify.value = notifyWith(notify.value, key, on) }
    const onDisk = async () => (await store.load())?.notify
    return { browserNotify, notify, skin, voiceCfg, lines, save, flip, onDisk, storage, set: async (key, on) => { await flip(key, on); await save(); await settle() }, pickSkin: async v => { skin.value = v; applySkin(v, { doc: null, storage }); await save(); await settle() }, voice: async patch => { Object.assign(voiceCfg, await saveVoicePatch(voiceApi, patch)); await settle() }, plan: () => notifyPlan(msg, { caps: capsWeb, notifyPrefs: notify.value, browserOn: browserNotify.isOn(), tabHidden: true }) }
  }
  return { tab, deaf: v => { open = !v; if (open) missed.length = 0 } }
}

test('#8488 兩個分頁：一頁關掉瀏覽器通知和通知聲音，另一頁馬上不跳也不響', async () => {
  const b = browser(), one = await b.tab(), two = await b.tab()
  await one.browserNotify.set(true)
  await settle()
  assert.deepEqual([two.plan().sound, Boolean(two.plan().browser)], ['msg', true])
  await one.browserNotify.set(false)
  await one.set('msg', false)
  assert.deepEqual([Boolean(two.plan().sound), Boolean(two.plan().browser)], [false, false])
  assert.equal(two.browserNotify.view().checked, false)
  assert.equal(two.storage.getItem(BROWSER_NOTIFY_KEY), '0')
})

test('#8488 兩個分頁：關掉一項之後在另一頁改別的，剛關掉的不會變回開；兩頁同時各改一項都留著', async () => {
  const b = browser(), one = await b.tab(), two = await b.tab()
  await one.set('msg', false)
  await two.set('nudge', false)
  const want = { toast: true, msg: false, nudge: false, file: true }
  assert.deepEqual([await one.onDisk(), one.notify.value, two.notify.value], [want, want, want])
  await one.flip('msg', true)
  await two.flip('file', false)
  await one.save()
  await settle()
  await two.save()
  await settle()
  const both = { toast: true, msg: true, nudge: false, file: false }
  assert.deepEqual([await one.onDisk(), one.notify.value, two.notify.value], [both, both, both])
  await one.set('msg', false)
  await two.set('msg', true)
  assert.deepEqual([one.notify.value.msg, two.notify.value.msg], [true, true], '最後改的算數，不會被先前改過的那頁擋住')
})

test('#8488 分頁被瀏覽器凍住沒聽到別頁改了什麼：在這頁改一項之前先讀最新的，別項不會被改回去', async () => {
  const b = browser(), one = await b.tab(), two = await b.tab()
  b.deaf(true)
  await one.set('msg', false)
  assert.equal(two.notify.value.msg, true)
  await two.set('nudge', false)
  assert.deepEqual(await two.onDisk(), { toast: true, msg: false, nudge: false, file: true })
})

test('#8488 還沒存進去就聽到別頁存檔：自己剛按的留著，別頁改的也跟上；沒存成過的也留著', async () => {
  const b = browser(), one = await b.tab(), two = await b.tab()
  await two.flip('nudge', false)
  await one.set('msg', false)
  assert.deepEqual(two.notify.value, { toast: true, msg: false, nudge: false, file: true })
  const real = two.storage.setItem
  two.storage.setItem = () => { throw new Error('空間滿了') }
  await assert.rejects(two.save())
  two.storage.setItem = real
  await one.set('file', false)
  assert.equal(two.notify.value.nudge, false)
  await two.save()
  assert.equal((await two.onDisk()).nudge, false)
  await two.flip('nudge', true)
  two.storage.setItem = () => { throw new Error('空間滿了') }
  await assert.rejects(two.save())
  two.storage.setItem = real
  await one.set('msg', true)
  assert.equal(two.notify.value.nudge, true, '改回跟開頁時一樣、但還沒存進去的也留著')
})

test('#8488 兩個分頁：自動念出新訊息和外觀，一頁改了另一頁馬上跟著', async () => {
  const b = browser(), one = await b.tab(), two = await b.tab()
  await one.voice({ tts_auto: true })
  assert.equal(shouldAutoSpeak(msg, two.voiceCfg, 'online'), true)
  await one.voice({ tts_auto: false })
  assert.equal(shouldAutoSpeak(msg, two.voiceCfg, 'online'), false)
  await one.pickSkin('line')
  assert.equal(two.skin.value, 'line')
  assert.equal(two.storage.getItem(SKIN_KEY), 'line')
})

test('#8488 別頁登出清掉存檔、存檔壞掉、裡面沒有提醒設定：這頁的開關不動', async () => {
  const b = browser(), one = await b.tab(), two = await b.tab()
  await one.set('msg', false)
  for (const text of ['壞掉的', '{}', JSON.stringify({ chats: '{"a":1}' }), JSON.stringify({ me: '{"skin":"line"}' })]) {
    one.storage.setItem(WEB_STORE_KEY, text)
    await settle()
    assert.equal(two.notify.value.msg, false, text)
  }
})

test('#8488 接線：網頁名單頁聽別頁改的設定；改提醒開關前先讀最新的；電腦和手機不聽', () => {
  const open = jsSource('ui/pages/list/chat-open.mjs')
  assert.match(open, /notifySync = isWeb \? createNotifySync\(\{ store: meStore, prefs: notifyPrefs \}\) : null/)
  assert.match(open, /if \(isWeb\) browserPage\(\)\.onStorage\(onOtherTabPrefs\(\{ notifySync, browserNotify, skin, voiceCfg, loadVoice: voiceApi\.cfgGet \}\)\)/)
  assert.match(jsSource('ui/pages/list/list.js'), /case 'notify': await notifySync\?\.catchUp\(\); if/)
})
