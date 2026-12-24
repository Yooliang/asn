import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createSaveNotice, watchSave } from '../../ui/lib/settings/save-notice.mjs'
import { patchWithFallback } from '../../ui/lib/settings/settings-save.mjs'
import { memStore } from '../helpers.mjs'

const rig = () => { const shown = []; return { shown, notice: createSaveNotice({ text: '沒存起來', show: t => shown.push(t) }) } }
const disk = () => new Error('寫不進去，請檢查磁碟空間')

test('#7227 存檔失敗說一次，一直失敗不重複；存成功過之後再壞，再說一次', () => {
  const { shown, notice } = rig()
  notice.ok()
  notice.fail(disk()); notice.fail(disk())
  assert.deepEqual(shown, ['沒存起來：寫不進去，請檢查磁碟空間'])
  notice.ok(); notice.fail(null)
  assert.deepEqual(shown.slice(1), ['沒存起來。'])
})

test('#7227 設定存檔：寫不進去、一直被占用都會說，錯誤不外漏；存成功不說', async t => {
  t.mock.method(console, 'warn', () => {})
  const { shown, notice } = rig()
  const st = memStore({})
  await watchSave(notice, patchWithFallback(st, { skin: 'a' }))
  assert.deepEqual(shown, [])
  await watchSave(notice, patchWithFallback({ ...st, patch: async () => { throw disk() } }, { skin: 'b' }))
  assert.deepEqual(shown, ['沒存起來：寫不進去，請檢查磁碟空間'])
  await watchSave(notice, patchWithFallback(st, { skin: 'b' }))
  const busy = async () => { throw Object.assign(new Error('讀不到'), { code: 'settings:unreadable' }) }
  await watchSave(notice, patchWithFallback({ ...st, patch: busy }, { skin: 'c' }, null, { wait: async () => {}, warn: () => {} }))
  assert.deepEqual(shown.slice(1), ['沒存起來。'])
})

test('#7227 對話存檔：成功與失敗都通知畫面', async () => {
  const store = memStore()
  const real = store.save
  let broken = false
  store.save = async d => { if (broken) throw disk(); await real(d) }
  const core = new AsnCore({ transport: { list: async () => ({ members: [] }), inbox: async () => ({ messages: [] }), ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
  const got = []
  core.on('saved', e => got.push(e?.message ?? null))
  await core.flush(); broken = true; await core.flush(); broken = false; await core.flush()
  assert.deepEqual(got, [null, disk().message, null])
})
