import test from 'node:test'
import assert from 'node:assert/strict'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { ROW_LINE_TEXT, rowLineOf } from '../../ui/lib/partner/row-line.mjs'
import { withCodes } from '../fake-relay.mjs'

const member = (extra = {}) => ({ name: '甲', status: 'idle', cwd_label: '我的服務', engine: 'service', detail: null, ...extra })
const friendsOf = (...agents) => buildFriends([withCodes({ id: 'H', name: '主機', agents })], { selfNode: 'self' })

test('_9281_模型名稱有特殊符號照樣看得到_只把會變成網頁語法和看不見的字換成空白', () => {
  const psm = model => friendsOf(member({ model }))[0].psm
  for (const name of ['7B · Q4', '公司模型（測試）', 'qwen, 30b', 'GPU#1', 'qwen3 30b']) assert.equal(psm(name), `我的服務・${name}`)
  assert.equal(psm('<img src=x onerror=1>'), '我的服務・img src=x onerror=1')
  assert.equal(psm('a\u202Eb\u0000\nc'), '我的服務・a b c')
  assert.equal(psm('字'.repeat(90)), `我的服務・${'字'.repeat(60)}`)
  assert.equal(psm(' <> '), '我的服務')
})

test('_9281_第二行選帳號或額度_自訂服務不寫成認不出帳號_別家照舊', () => {
  const [f, claude] = friendsOf(member(), member({ name: '丙', engine: 'claude' }))
  for (const mode of ['account', 'quota']) {
    assert.equal(rowLineOf(mode, f).text, '自訂服務，沒有帳號和額度')
    assert.ok(rowLineOf(mode, claude).text.includes(ROW_LINE_TEXT.noAccount))
  }
})

test('_9281_整台只有自訂服務_設備頁不寫成還沒回報_沒有夥伴的照舊', () => {
  const dev = agents => buildDeviceTree({ friends: friendsOf(...agents) }).find(d => d.key === 'H')
  assert.equal(dev([member()]).empty, '這台只有自訂服務的夥伴，不用登入廠商')
  assert.equal(dev([member(), member({ name: '丙', engine: 'codex' })]).empty, '')
  assert.equal(dev([member({ engine: null })]).empty, '這台設備還沒有回報任何廠商')
})
