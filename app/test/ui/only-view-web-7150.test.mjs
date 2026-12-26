import test from 'node:test'
import assert from 'node:assert/strict'
import { ONLY_ALL_LABEL, onlyViewOptions } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'

const friends = [
  { id: 'P/小甲', node: 'P', device: '測試機', nick: '小甲', status: 'online', engine: 'claude' },
  { id: 'Q/小丁', node: 'Q', device: '辦公室', nick: '小丁', status: 'online', engine: 'claude' },
]
const webTabs = list => pageTabs(list, 'device', { selfNode: '', selfName: '網頁', nodeNames: new Map([['P', '測試機'], ['Q', '辦公室']]) }).all

test('#7150 網頁版只看：自己這一台沒有代號、也不能有夥伴，不列進選項；值不跟「全部」撞在一起', () => {
  const tabs = webTabs(friends)
  assert.ok(tabs.some(t => t.key === '' && t.label === '網頁'), '頁籤裡真的有網頁自己那一台')
  assert.deepEqual(onlyViewOptions('device', tabs, 'aero'), [{ value: '', label: ONLY_ALL_LABEL }, { value: 'P', label: '測試機' }, { value: 'Q', label: '辦公室' }])
})

test('#7150 網頁版只看：別的電腦只有一台時沒得選，不顯示', () => {
  assert.deepEqual(onlyViewOptions('device', webTabs(friends.slice(0, 1)), 'aero'), [])
})
