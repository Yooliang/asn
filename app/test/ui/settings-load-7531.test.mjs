import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeSettingsApi, makeStore } from '../../ui/lib/core/tauri.mjs'
import { loadMovedMe } from '../../ui/lib/mobile/legacy-phone-prefs.mjs'
import { patchWithFallback } from '../../ui/lib/settings/settings-save.mjs'
import { LOAD_GAP_MS, LOAD_TRIES, isHeldStore } from '../../ui/lib/settings/settings-load.mjs'
import { saveVoicePatch } from '../../ui/lib/voice/voice-prefs.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const unreadable = () => Object.assign(new Error('設定檔暫時讀不到'), { code: 'settings:unreadable' })
const quiet = { warn: () => {} }

function disk(text, blockedReads) {
  const file = { text, reads: 0, writes: 0 }
  const call = async (cmd, args) => {
    if (cmd === 'store_load') { file.reads++; if (file.reads <= blockedReads) throw unreadable(); return file.text }
    file.writes++
    if (cmd === 'store_save') file.text = args.text
    else file.text = JSON.stringify({ ...JSON.parse(file.text), ...args.patch })
  }
  return { file, store: makeStore('me', makeSettingsApi(call)) }
}
const SAVED = JSON.stringify({ skin: 'line', closeTo: 'quit' })

test('開機時檔案短暫被占用：等它放開，照常用原本的設定，也照常存（#7531）', async () => {
  const { file, store } = disk(SAVED, 3)
  const waits = []
  const me = await loadMovedMe(store, { ...quiet, wait: async ms => { waits.push(ms) } })
  assert.equal(me.skin, 'line')
  assert.deepEqual(waits, [LOAD_GAP_MS, LOAD_GAP_MS, LOAD_GAP_MS])
  assert.equal(isHeldStore(store), false)
  assert.equal(await patchWithFallback(store, { skin: 'aero' }, null, quiet), true)
  assert.deepEqual(JSON.parse(file.text), { skin: 'aero', closeTo: 'quit' })
})

test('一直讀不到：用預設值開起來，之後檔案放開了也不寫，原檔一字不動（#7531）', async () => {
  const { file, store } = disk(SAVED, LOAD_TRIES)
  const told = []
  assert.deepEqual(await loadMovedMe(store, { warn: m => told.push(m), wait: async () => {} }), {})
  assert.equal(file.reads, LOAD_TRIES)
  assert.equal(told.length, 1)
  assert.equal(isHeldStore(store), true)
  assert.equal(await patchWithFallback(store, { skin: 'aero' }, { skin: 'aero' }, { ...quiet, wait: async () => {} }), false)
  await assert.rejects(store.save({ skin: 'aero' }))
  assert.equal(file.writes, 0)
  assert.equal(file.text, SAVED)
})

test('還沒有檔、檔案壞掉都不等，跟以前一樣可以存（#7531）', async () => {
  for (const text of [null, '{壞掉']) {
    const { file, store } = disk(text, 0)
    assert.deepEqual(await loadMovedMe(store, { ...quiet, wait: async () => assert.fail('不該等') }), {})
    assert.equal(file.reads, 1)
    await store.save({ skin: 'aero' })
    assert.equal(file.text, '{"skin":"aero"}')
  }
})

test('別種錯誤原樣丟出，不會當成被占用一直等（#7531）', async () => {
  const store = makeStore('me', { load: async () => { throw new Error('存檔名稱不合格') } })
  await assert.rejects(loadMovedMe(store, { ...quiet, wait: async () => assert.fail('不該等') }), /存檔名稱不合格/)
})

test('讀不到時名單頁開起來就說明，別讓人以為設定不見了（#7531）', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /app\.mount\('#app'\)\s+if \(isHeldStore\(meStore\)\) notify\('settings_unread'\)/)
})

test('語音設定改一項：先重讀存檔再改，開機沒讀到的其他三項不會變回預設（#7531）', async () => {
  let file = { tts_voice: 'v1', tts_auto: true, stt_lang: 'en', stt_model: 'base' }
  const api = { cfgGet: async () => file, cfgSet: async c => { file = c } }
  assert.deepEqual(await saveVoicePatch(api, { tts_auto: false }), { tts_voice: 'v1', tts_auto: false, stt_lang: 'en', stt_model: 'base' })
  assert.deepEqual(file, { tts_voice: 'v1', tts_auto: false, stt_lang: 'en', stt_model: 'base' })
  await assert.rejects(saveVoicePatch({ ...api, cfgSet: async () => { throw unreadable() } }, { stt_lang: 'zh' }), /暫時讀不到/)
  assert.equal(file.stt_lang, 'en')
  assert.match(jsSource('ui/pages/list/use-devices-voice.mjs'), /Object\.assign\(voiceCfg, await saveVoicePatch\(voiceApi, patch\)\)/)
})
