// 雲端夥伴的判斷（#930，0.2.15 PR①；2026-12-07 擁有者重新定義，#2867）：規則集中在 device-state.mjs 的 isCloudNode，電腦版與手機版的設備樹都用它。
// 規則：只有大廠自己的雲端代理（名單上的引擎全部是 cloud）才算雲端夥伴；自己的實體機或虛擬機（含無視窗的主機、日本VM、Aegis）一律是電腦；
// 沒有證據就回 null，不從「沒有帳號回報」去猜。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { engineEvidence, isCloudNode } from '../../ui/lib/device/device-state.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'

const REPORTED = { error: '', reportedAt: '2026-11-07T10:00:00Z', asnOnline: false, accounts: [] }
const NEVER = { error: '', reportedAt: '', asnOnline: false, accounts: [] }

test('Grok 雲端：名單只有雲端代理、沒有電腦版 ASN → 雲端（不必等帳號回報）', () => {
  assert.equal(isCloudNode({ engines: ['cloud'] }), true)
  assert.equal(isCloudNode({ engines: ['cloud', 'cloud'], rep: NEVER }), true)
})

test('自己的機器不是雲端（#2867）：Aegis 轉接橋、日本VM、無視窗主機——沒有帳號回報、夥伴在線，也不猜成雲端', () => {
  // 舊規則 5 會把這幾種判成雲端：「讀到帳號回報、從沒送過、夥伴有人在線」
  assert.equal(isCloudNode({ engines: ['aegis'], rep: NEVER }), null, '牧陽 Aegis 的轉接橋')
  assert.equal(isCloudNode({ engines: ['claude', 'pi'], rep: NEVER }), null, '日本VM：橋＋代理（Linux 平台）')
  assert.equal(isCloudNode({ engines: ['claude', 'pi', 'aegis'], rep: NEVER }), null, '無視窗主機：無頭橋、引擎各種都有')
  assert.equal(isCloudNode({ engines: ['claude'], rep: NEVER }), null, '只有一個 Claude 視窗的無頭橋')
  assert.equal(isCloudNode({ engines: ['pi'] }), null, '手機還沒讀到帳號回報：同樣不猜')
})

test('不從「沒有帳號回報」猜雲端：同樣的資料，橋有沒有更新（會不會送帳號回報）標示都一樣', () => {
  // 無頭橋更新前沒有帳號回報、更新後有（#2864）：兩種狀況都不能是雲端，也不能跳來跳去
  const SENT = { error: '', reportedAt: '2026-12-07T01:00:00Z', asnOnline: false, accounts: [] }
  for (const engines of [['claude', 'pi'], ['aegis']]) {
    assert.equal(isCloudNode({ engines }), null, '還沒讀到')
    assert.equal(isCloudNode({ engines, rep: NEVER }), null, '讀到了、從沒送過')
    assert.equal(isCloudNode({ engines, rep: SENT }), false, '更新後送過回報：是電腦')
  }
})

test('名單上的引擎怎麼看：全是雲端代理、有認得的別的引擎、沒有證據', () => {
  assert.equal(engineEvidence(['cloud', 'CLOUD']), 'cloud')
  assert.equal(engineEvidence(['cloud', 'claude']), 'machine')
  assert.equal(engineEvidence(['aegis']), 'machine')
  assert.equal(engineEvidence(['pi', 'claude']), 'machine')
  assert.equal(engineEvidence([]), 'none')
  assert.equal(engineEvidence(undefined), 'none')
  assert.equal(engineEvidence([null, '']), 'none')
  assert.equal(engineEvidence(['other']), 'none', '不認得的引擎不算證據（engineKey 對沒帶引擎也沒帶種類的夥伴回 other）')
  assert.equal(engineEvidence(['cloud', 'other']), 'none')
})

test('實體電腦：有電腦版 ASN 的帳號回報（即使現在離線）或現在有 ASN 在線 → 不是雲端', () => {
  assert.equal(isCloudNode({ engines: ['claude'], rep: REPORTED }), false, '曾經回報過')
  assert.equal(isCloudNode({ engines: ['claude'], asnOnline: true }), false, '現在在線，還沒讀帳號回報')
  assert.equal(isCloudNode({ engines: ['cloud'], asnOnline: true }), false, '電腦版 ASN 上掛了雲端代理的視窗，仍是電腦')
  assert.equal(isCloudNode({ engines: ['cloud'], asnOnline: true, cloudAgent: true }), true, '#5510 邀請建的雲端代理自己送在線/版本回報，仍是雲端')
  assert.equal(isCloudNode({ engines: [], rep: REPORTED }), false, '沒有夥伴也一樣')
})

test('手機與本機 → 不是雲端', () => {
  assert.equal(isCloudNode({ phone: true, engines: ['cloud'], rep: NEVER }), false)
  assert.equal(isCloudNode({ self: true, rep: NEVER }), false)
})

test('資料不夠就回 null（不猜）：還沒讀帳號回報、讀取失敗、只有名單沒有回報', () => {
  assert.equal(isCloudNode({ engines: ['claude'] }), null, '手機還沒讀這台的帳號回報、ASN 也不在線')
  assert.equal(isCloudNode({ engines: ['claude'], rep: { error: '讀不到', reportedAt: '' } }), null, '讀取失敗')
  assert.equal(isCloudNode({ engines: [] }), null, '只有名單節點、什麼都沒有')
  assert.equal(isCloudNode({ engines: ['cloud', 'claude'] }), null, '混了別的引擎，不能只靠引擎判斷')
})

test('舊版沒帶平台：平台空也照規則判斷（平台本來就不參與）', () => {
  assert.equal(isCloudNode({ engines: ['claude'], rep: NEVER }), null)
  assert.equal(isCloudNode({ engines: ['claude'], rep: REPORTED }), false)
  assert.equal(isCloudNode({ engines: ['cloud'], rep: NEVER }), true)
})

// 一份假資料：本機電腦、實體電腦（有回報）、Grok 雲端、Aegis 橋、日本VM、另一支手機、還沒讀到回報的電腦
const friends = [
  { id: 'a', node: 'self1', agent: '小甲', engine: 'claude', device: '工作機' },
  { id: 'b', node: 'pc2', agent: '小乙', engine: 'claude', device: '家用' },
  { id: 'c', node: 'grok1', agent: 'Grok', engine: 'cloud', device: 'Grok 雲端' },
  { id: 'd', node: 'aeg1', agent: '小牧', engine: 'aegis', device: '牧陽 Aegis' },
  { id: 'e', node: 'jp1', agent: 'MiniMax1', engine: 'pi', device: '日本VM' },
  { id: 'f', node: 'ph1', agent: '手機', kind: 'phone', device: '手機' },
  { id: 'g', node: 'pc3', agent: '小丙', engine: 'codex', device: '筆電' },
]
const machines = { pc2: { platform: 'windows' }, jp1: { platform: 'linux' }, ph1: { platform: 'android' } }
const expected = { self1: false, pc2: false, grok1: true, aeg1: null, jp1: null, ph1: false, pc3: null }   // 只有 Grok 雲端是雲端；Aegis、日本VM 是自己的機器（#2867）

test('電腦版設備樹每台多帶 cloud，分組照規則', () => {
  const tree = buildDeviceTree({ friends, selfNode: 'self1', machines, reports: { pc2: REPORTED, aeg1: NEVER, jp1: NEVER } })
  assert.deepEqual(Object.fromEntries(tree.map(d => [d.key, d.cloud])), expected)
})

test('電腦版與手機版拿同一份資料，雲端分組一樣（手機用自己的帳號回報形狀）', () => {
  const desk = buildDeviceTree({ friends, selfNode: 'self1', machines, reports: { pc2: REPORTED, aeg1: NEVER, jp1: NEVER } })
  const mobileRep = r => ({ loading: false, asnOnline: false, reportedAt: r.reportedAt, msg: r.error, list: [] })
  const phone = acctDeviceTree({ friends, selfNode: 'self1', machines, reports: { pc2: mobileRep(REPORTED), aeg1: mobileRep(NEVER), jp1: mobileRep(NEVER), pc3: { loading: true } } })
  const pick = t => Object.fromEntries(t.map(d => [d.key, d.cloud]))
  assert.deepEqual(pick(phone), pick(desk))
})

test('只加 cloud 欄位，不改既有的種類（手機／電腦）與其他欄位', () => {
  const tree = buildDeviceTree({ friends, selfNode: 'self1', machines, reports: { pc2: REPORTED, aeg1: NEVER, jp1: NEVER } })
  const by = Object.fromEntries(tree.map(d => [d.key, d]))
  assert.equal(by.grok1.kind, '電腦', '分組與顯示在之後的 PR 才改')
  assert.equal(by.ph1.kind, '手機')
})

test('離線超過 90 天的實體電腦（後台已清掉帳號回報、名單只剩離線的 claude 視窗）→ null，不判成雲端；夥伴在線的同樣是 null', () => {
  const old = [{ id: 'z', node: 'pc90', agent: '小丁', engine: 'claude', device: '舊電腦', status: 'offline' }]
  const tree = buildDeviceTree({ friends: old, selfNode: 'self1', reports: { pc90: NEVER } })
  assert.equal(tree.find(d => d.key === 'pc90').cloud, null)
  const live = buildDeviceTree({ friends: [{ ...old[0], status: 'idle' }], selfNode: 'self1', reports: { pc90: NEVER } })
  assert.equal(live.find(d => d.key === 'pc90').cloud, null, '夥伴有人在線也一樣：舊規則 5 會判成雲端')
})

test('手機路徑：帳號回報帶 asnOnline:true、reportedAt 空 → 不是雲端（看回報裡的在線，不只看名單的 asn）', () => {
  assert.equal(isCloudNode({ engines: ['claude'], rep: { error: '', reportedAt: '', asnOnline: true } }), false)
  const f = [{ id: 'y', node: 'pc4', agent: '小戊', engine: 'claude', device: '新電腦', status: 'idle' }]
  const phone = acctDeviceTree({ friends: f, selfNode: 'ph0', reports: { pc4: { loading: false, asnOnline: true, reportedAt: '', msg: '', list: [] } } })
  assert.equal(phone.find(d => d.key === 'pc4').cloud, false)
})

test('有帳號回報的雲端代理也標雲端（#3408）：引擎全是雲端代理、沒有 ASN 在線，送過回報不取消雲端標示', () => {
  assert.equal(isCloudNode({ engines: ['cloud'], rep: REPORTED }), true)
  assert.equal(isCloudNode({ engines: ['cloud', 'cloud'], rep: REPORTED }), true)
  assert.equal(isCloudNode({ engines: ['cloud'], rep: { ...REPORTED, asnOnline: true } }), false, '有 ASN presence 仍是電腦')
  assert.equal(isCloudNode({ engines: ['cloud'], asnOnline: true, rep: REPORTED }), false, '名單有 ASN 視窗在線仍是電腦')
  assert.equal(isCloudNode({ engines: ['cloud', 'claude'], rep: REPORTED }), false, '混了別的引擎又送過回報：是電腦')
})

test('芋圓形狀（#3408）：engine=muse、節點是雲端代理、送 Muse 帳號回報 → 標雲端且帳號照常顯示，電腦手機一樣', () => {
  const now = Date.parse('2026-12-11T14:00:00Z')
  const f = [{ id: 'yuyuan', node: 'nc47a65bc', agent: '芋圓', engine: 'muse', device: '雲端代理', cloudNode: true, status: 'idle' }]
  const rep = { error: '', reportedAt: '2026-12-11T13:58:00Z', asnOnline: false, accounts: [{ vendor: 'muse', email: 'muse-4ntl@muse.ai', plan: 'free', current: true }] }
  const desk = buildDeviceTree({ friends: f, selfNode: 'self1', reports: { nc47a65bc: rep }, now })
  const d = desk.find(x => x.key === 'nc47a65bc')
  assert.equal(d.cloud, true)
  assert.equal(d.kindLabel, '雲端')
  assert.equal(d.vendors.find(v => v.key === 'muse')?.account, 'muse-4ntl@muse.ai · free')
  assert.equal(d.vendors.find(v => v.key === 'muse')?.stateText, '已登入 muse-4ntl@muse.ai')
  const phone = acctDeviceTree({ friends: f, selfNode: 'ph0', reports: { nc47a65bc: { loading: false, asnOnline: false, reportedAt: rep.reportedAt, msg: '', list: rep.accounts } }, now })
  const p = phone.find(x => x.key === 'nc47a65bc')
  assert.equal(p.cloud, true)
  assert.equal(p.kindLabel, '雲端')
  assert.equal(p.vendors.find(v => v.key === 'muse')?.account, 'muse-4ntl@muse.ai · free')
})

test('雲端代理帳號回報讀不到時不標「讀不到帳號資料」（#3408）', () => {
  const now = Date.parse('2026-12-11T14:00:00Z')
  const f = [{ id: 'yuyuan', node: 'nc47a65bc', agent: '芋圓', engine: 'muse', device: '雲端代理', cloudNode: true, status: 'idle' }]
  const rep = { error: '', reportedAt: '2026-12-11T10:00:00Z', asnOnline: false, failCount: 5, accounts: [{ vendor: 'muse', email: 'muse-4ntl@muse.ai', plan: 'free', current: true }] }
  const d = buildDeviceTree({ friends: f, selfNode: 'self1', reports: { nc47a65bc: rep }, now }).find(x => x.key === 'nc47a65bc')
  assert.equal(d.cloud, true)
  assert.equal(d.reportStatus, 'none')
  assert.equal(d.reportTag, '')
})
