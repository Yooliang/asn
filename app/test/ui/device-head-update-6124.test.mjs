import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { remoteUpdateButton, selfUpdateView } from '../../ui/lib/update/remote-update.mjs'
import { initialUpdateState, withAvailable, withFailure, withInstalling } from '../../ui/lib/update/update.mjs'

const src = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const available = withAvailable(initialUpdateState(), { version: '9.9.9' })
const own = (local, o = {}) => remoteUpdateButton({ mine: {}, node: 'W', self: true, local, ...o })

test('#6124 自己這台的鈕跟通知列同一個更新狀態', () => {
  assert.equal(own(initialUpdateState()), null)
  assert.deepEqual([own(available).label, own(available).busy, own(available).tone], ['更新', false, 'idle'])
  const running = own(withInstalling(available))
  assert.deepEqual([running.label, running.busy, running.tone], ['更新中…', true, 'busy'])
  const failed = own(withFailure(available, '下載失敗'))
  assert.deepEqual([failed.label, failed.busy, failed.tone, failed.title], ['更新失敗，重試', false, 'err', '下載失敗'])
  assert.equal(selfUpdateView(), null)
})

test('#6124 手機那一列不出鈕，別台的判斷不看本機更新狀態', () => {
  assert.equal(own(available, { phone: true }), null)
  assert.equal(remoteUpdateButton({ mine: { W: null }, node: 'W', version: undefined, releases: { entries: [] }, local: available }), null)
})

test('#6124 群組標題列只剩更新鈕：沒有圓點與「有新版」，鈕靠右', () => {
  const html = src('pages/list/list.html')
  const head = html.slice(html.indexOf('<asn-group-head'), html.indexOf('</asn-group-head>'))
  assert.match(head, /v-if="g\.kind === 'device' && remoteBtn\(g\.node\)"/)
  assert.doesNotMatch(head, /asn-dot|asn-new|有新版<|asnBadge/)
  const css = src('themes/base/style.css')
  assert.match(css, /\n\.asn-upd\{margin-left:auto;/)
  assert.doesNotMatch(css, /asn-dot|asn-new/)
})

test('#6124 自己這台按下去走本機更新，別台照舊送遠端要求', () => {
  const roster = src('pages/list/core-roster.mjs')
  assert.match(roster, /remoteBtn = node => remoteUpdateButton\(\{[^\n]*local: upd/)
  assert.match(roster, /requestRemoteUpdate = node => \(node === info\.node \? installUpdate\(\) : remoteFlow\.request\(node\)\)/)
})
