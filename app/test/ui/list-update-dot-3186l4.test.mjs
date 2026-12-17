import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { playUpdateSummary, playUpdateView } from '../../ui/lib/update/play-update.mjs'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const rel = { phase: 'ok', entries: [{ version: '0.3.5', date: '', lines: [], platforms: ['官網', 'Play'] }] }
const rowSummary = view => catSummary('update', { autoCheck: true, updateText: playUpdateSummary(view) })

test('手機「更新」列摘要照 Play 版本：有新版、最新、讀不到', () => {
  assert.equal(rowSummary(playUpdateView(rel, '0.3.1')), '有新版本 0.3.5')
  assert.equal(rowSummary(playUpdateView(rel, '0.3.5')), '已是最新版本')
  assert.equal(rowSummary(playUpdateView({ phase: 'error', entries: [] }, '0.3.1')), '這個版本不提供自動檢查')
})

test('電腦沒傳 updateText：摘要照舊顯示自動檢查', () => {
  assert.equal(catSummary('update', { autoCheck: true }), '自動檢查：開')
  assert.equal(catSummary('update', { autoCheck: false }), '自動檢查：關')
})

test('清單頁接線：手機才傳 updateText；設定分頁與更新列的紅點看 Play 新版', () => {
  const list = read('../../ui/pages/list/list.js')
  assert.match(read('../../ui/pages/list/use-devices-voice.mjs'), /\.\.\.\(isPhone \? \{ updateText: playUpdateSummary\(playView\.value\) \} : \{\}\)/)
  assert.match(list, /useDevicesVoice\(\{[^\n]*playView: phonePlay\.view \}\)/)
  assert.match(list, /const playNew = \(\) => phonePlay\.view\.value\?\.kind === 'new'/)
  assert.match(list, /updateWaiting: \(\) => \(upd\.phase !== 'idle' && !!upd\.info\) \|\| playNew\(\)/)
  assert.match(list, /update: upd\.phase === 'available' \|\| playNew\(\) \}\)/)
})
