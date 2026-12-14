// 雲端代理在名單上的真實形狀（#2867 一審）：不只 engine 寫 cloud。
// 雲端代理文件的註冊範例寫 engine:"grok"，名單的節點種類是 grok（#234）；倉庫判斷「是不是雲端代理」的單一出處是
// partner-ops.mjs 的 partnerEngine（引擎 cloud／cloud-agent，或節點種類 grok）。設備樹要用它，不能自己只認 engine === 'cloud'。
// 電腦版（buildDeviceTree）與手機版（acctDeviceTree）都走同一份判斷，兩邊各驗一遍。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { nextCloudNodes } from '../../ui/lib/account/cloud-memory.mjs'

const NEVER = { error: '', reportedAt: '', asnOnline: false, accounts: [] }   // 讀到了、從沒送過帳號回報
const mobileRep = r => ({ loading: false, asnOnline: false, reportedAt: r.reportedAt, msg: r.error, list: [] })

// 名單上雲端代理的各種寫法（都要標雲端）
const CLOUD_SHAPES = {
  '引擎 grok、節點種類 grok（文件的註冊寫法）': { engine: 'grok', kind: 'grok' },
  '沒帶引擎、節點種類 grok': { kind: 'grok' },
  '引擎 cloud': { engine: 'cloud' },
  '引擎 cloud-agent': { engine: 'cloud-agent' },
  '引擎 cloud、節點種類 grok': { engine: 'cloud', kind: 'grok' },
}
const row = (extra, status = 'idle') => ({ id: `G/小格`, node: 'G', agent: '小格', device: 'Grok 雲端', status, ...extra })
const both = (friends, extra = {}) => ({
  desk: buildDeviceTree({ friends, nodeOrder: ['G'], selfNode: 'P', reports: { G: NEVER }, ...extra }),
  phone: acctDeviceTree({ friends, nodeOrder: ['G'], selfNode: 'P', reports: { G: mobileRep(NEVER) }, ...extra }),
})
const pick = tree => { const d = tree.find(r => r.key === 'G'); return [d.cloud, d.kindLabel] }

test('名單上雲端代理的每一種寫法都標「雲端」（電腦版、手機版一樣）', () => {
  for (const [name, shape] of Object.entries(CLOUD_SHAPES)) {
    const { desk, phone } = both([row(shape)])
    assert.deepEqual(pick(desk), [true, '雲端'], `電腦版：${name}`)
    assert.deepEqual(pick(phone), [true, '雲端'], `手機版：${name}`)
  }
})

test('這幾種寫法在本機有舊記憶時仍是雲端，而且下一份記憶繼續記住（離線的雲端代理也是）', () => {
  for (const [name, shape] of Object.entries(CLOUD_SHAPES)) {
    for (const status of ['idle', 'offline']) {
      const { desk, phone } = both([row(shape, status)], { cloudNodes: ['G'] })
      assert.deepEqual(pick(desk), [true, '雲端'], `電腦版 ${status}：${name}`)
      assert.deepEqual(pick(phone), [true, '雲端'], `手機版 ${status}：${name}`)
      assert.deepEqual(nextCloudNodes(['G'], desk), ['G'], `${status}：${name}`)
    }
  }
})

test('本機的 Grok 背景工作者（引擎 grok、沒有節點種類）是自己的機器，不標雲端；有舊記憶也不沿用', () => {
  const { desk, phone } = both([row({ engine: 'grok' })], { cloudNodes: ['G'] })
  assert.deepEqual(pick(desk), [null, '電腦'])
  assert.deepEqual(pick(phone), [null, '電腦'])
  assert.deepEqual(nextCloudNodes(['G'], desk), [], '舊記憶失效')
})

test('同一台有雲端代理、也有別的引擎（掛著雲端代理視窗的電腦）：不是雲端，名單順序不影響', () => {
  const cloud = row({ engine: 'grok', kind: 'grok' })
  const claude = { id: 'G/小乙', node: 'G', agent: '小乙', device: 'Grok 雲端', status: 'idle', engine: 'claude' }
  for (const friends of [[cloud, claude], [claude, cloud]]) {
    const { desk, phone } = both(friends, { cloudNodes: ['G'] })
    assert.deepEqual(pick(desk), [null, '電腦'], friends.map(f => f.agent).join('→'))
    assert.deepEqual(pick(phone), [null, '電腦'], friends.map(f => f.agent).join('→'))
    assert.deepEqual(nextCloudNodes(['G'], desk), [], '舊記憶也不沿用')
  }
})
