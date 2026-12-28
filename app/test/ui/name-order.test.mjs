import test from 'node:test'
import assert from 'node:assert/strict'
import { byName } from '../../ui/lib/core/value.mjs'
import { rosterOrder, sortFriends } from '../../ui/lib/chat/search.mjs'
import { EMPTY_PINS } from '../../ui/lib/chat/chat-pins.mjs'
import { pageItems } from '../../ui/lib/roster/dims.mjs'

const names = ['開發10', '開發2', '開發1', '開發11']
const right = ['開發1', '開發2', '開發10', '開發11']
const friends = names.map((nick, i) => ({ id: `n/${i}`, node: 'n', nick, status: 'online' }))
const nicks = list => list.map(f => f.nick)

test('#7610 照名字排：名字後面有編號的照數字大小排，2 在 10 前面', () => {
  assert.deepEqual([...names].sort(byName), right)
  assert.deepEqual(nicks(sortFriends(friends)), right)
  assert.deepEqual(nicks([...friends].sort(rosterOrder(EMPTY_PINS, 'name'))), right)
  assert.deepEqual(nicks(pageItems(friends, 'device', 'n', () => true, null)), right)
})

test('#7610 照名字排：沒有名字不會出錯，沒有編號的跟原本一樣', () => {
  assert.equal(byName(undefined, null), 0)
  const plain = ['小美', '阿寶', 'Alpha', 'beta', '黑輪', '湯圓', '皮皮']
  assert.deepEqual([...plain].sort(byName), [...plain].sort((a, b) => a.localeCompare(b, 'zh-Hant')))
})
