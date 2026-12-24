// 名單全域搜尋：跨分頁比對、分組仍照設定。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mentionOptions } from '../../ui/lib/chat/mention.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { friendMatchesQuery, normalizeSearchQuery, rosterListItems, rosterShownGroups } from '../../ui/lib/chat/search.mjs'

const plain = s => String(s ?? '')
const F = (node, device, nick, status = 'online', engine = null) => ({ id: `${node}/${nick}`, node, device, nick, status, engine })

const SAMPLE = [
  F('H', '家用機', 'Alpha', 'online', 'claude'),
  F('H', '家用機', 'Beta', 'busy', 'claude'),
  F('W', '工作機', 'Alpha-W', 'offline', 'claude'),
  F('G', 'grok機', 'GrokBot', 'away', null),
]

test('normalizeSearchQuery：去空白、轉小寫', () => {
  assert.equal(normalizeSearchQuery('  AbC  '), 'abc')
  assert.equal(normalizeSearchQuery(''), '')
})

test('friendMatchesQuery：比對暱稱（不分大小寫）', () => {
  assert.equal(friendMatchesQuery(F('H', 'h', 'Hello'), 'hel', plain), true)
  assert.equal(friendMatchesQuery(F('H', 'h', 'Hello'), 'xyz', plain), false)
  assert.equal(friendMatchesQuery(F('H', 'h', 'Hello'), '', plain), true)
})

test('rosterListItems：無關鍵字只取目前分頁', () => {
  const onH = rosterListItems(SAMPLE, { tabDim: 'device', tabKey: 'H', query: '', plainText: plain })
  assert.deepEqual(onH.map(f => f.nick), ['Alpha', 'Beta'])
  const claude = rosterListItems(SAMPLE, { tabDim: 'engine', tabKey: 'claude', query: '  ', plainText: plain })
  assert.deepEqual(claude.map(f => f.nick), ['Alpha', 'Beta', 'Alpha-W'])
})

test('rosterListItems：有關鍵字跨所有分頁', () => {
  const hits = rosterListItems(SAMPLE, { tabDim: 'device', tabKey: 'H', query: 'alpha', plainText: plain })
  assert.deepEqual(hits.map(f => f.nick), ['Alpha', 'Alpha-W'])
  const grok = rosterListItems(SAMPLE, { tabDim: 'device', tabKey: 'H', query: 'grok', plainText: plain })
  assert.deepEqual(grok.map(f => f.nick), ['GrokBot'])
})

test('rosterShownGroups：全域搜尋仍依分組設定', () => {
  const g = rosterShownGroups(SAMPLE, {
    tabDim: 'device', tabKey: 'H', groupDim: 'device', selfNode: 'H', query: 'alpha', plainText: plain,
  })
  assert.deepEqual(g.map(x => x.label), ['家用機', '工作機'])
  assert.deepEqual(g[0].items.map(f => f.nick), ['Alpha'])
  assert.deepEqual(g[1].items.map(f => f.nick), ['Alpha-W'])
})

test('#7606 找名字時全形半形、臺和台、中間的空白都當作一樣（名單、群組、@ 選單）', () => {
  const pairs = [['台積電', '臺積電採購'], ['臺北', '台北辦公室'], ['asn', 'ＡＳＮ開發'], ['ＡＳＮ', 'asn開發'], ['客服小美', '客服 小美'], ['客服　小美', '客服小美'], ['A1', 'Ａ１棟']]
  for (const [typed, name] of pairs) {
    assert.equal(friendMatchesQuery({ nick: name }, normalizeSearchQuery(typed), plain), true, `${typed} ${name}`)
    assert.equal(roomItems([{ id: 'r', name, members: [] }], { query: typed }).length, 1, `${typed} ${name}`)
    assert.equal(mentionOptions([{ label: name, kind: 'human' }], typed).length, 1, `${typed} ${name}`)
  }
  assert.equal(friendMatchesQuery({ nick: '台中' }, normalizeSearchQuery('台北'), plain), false)
  assert.deepEqual(mentionOptions([{ label: '小臺', kind: 'human' }, { label: '臺積電', kind: 'human' }], '台').map(o => o.label), ['臺積電', '小臺'])
})
