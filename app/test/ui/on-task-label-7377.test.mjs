import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildFriends, mergeFriends } from '../../ui/lib/roster/roster.mjs'
import { markOnTask } from '../../ui/lib/device/presence.mjs'
import { statusNote, tabSay } from '../../ui/lib/roster/tabs.mjs'
import { nameplateView } from '../../ui/lib/chat/actionbar.mjs'
import { friendStatusText } from '../../ui/lib/partner/partner-status.mjs'
import { DEFAULT_LANG, setLang } from '../../ui/lib/i18n/lang.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { aiChoices, aiRowInfo } from '../../ui/lib/rooms/groups.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { deviceRowLine } from '../../ui/lib/device/device-order.mjs'
import { accountCloudSlot } from '../../ui/lib/account/account-roster.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { savedFriendOf } from '../../ui/lib/core/saved-friend.mjs'

const ON_TASK_TEXT = '工作時才在'
const PID = 'p_00000000000000000001'
const agent = { name: '小雲', partner_id: PID, engine: 'claude', status: 'idle' }
const member = (over = {}, online = false) => ({
  id: 'CL', name: '雲端甲', kind: 'cloud', machine: '雲端代理', online,
  agents: online ? [{ ...agent, online: true }] : [], offline_agents: online ? [] : [{ ...agent, online: false }], ...over,
})
const merge = (known, members) => markOnTask(mergeFriends(known, buildFriends(members, {})), members)
const one = m => merge([], [m])[0]
const shown = f => ({
  list: statusNote(f.status, f.onTask), tab: tabSay(f.nick, f), plate: nameplateView(f).state, phone: friendStatusText(f),
  pick: aiRowInfo(aiChoices([f])[0]).offlineText, device: buildDeviceTree({ friends: [f], selfNode: 'ME' }).find(d => d.key === f.node)?.onlineText,
})

test('不常駐的雲端夥伴離線：名單、標題、手機標題、挑夥伴、設備頁都寫同一句，外觀照離線的灰', () => {
  const f = one(member({ resident: false }))
  assert.deepEqual(shown(f), { list: `(${ON_TASK_TEXT})`, tab: `小雲，${ON_TASK_TEXT}`, plate: ON_TASK_TEXT, phone: ON_TASK_TEXT, pick: ON_TASK_TEXT, device: ON_TASK_TEXT })
  assert.equal(f.status, 'offline')
  assert.equal(nameplateView(f).offline, true)
  assert.match(deviceRowLine(buildDeviceTree({ friends: [f], selfNode: 'ME' }).find(d => d.key === f.node)), new RegExp(`${ON_TASK_TEXT}$`))
})

test('在線時照原本的字；常駐的、沒回報過的、電腦上的離線照舊', () => {
  assert.deepEqual(shown(one(member({ resident: false }, true))), { list: '', tab: '小雲', plate: '在線', phone: '線上', pick: '', device: '在線' })
  const before = { list: '(離線)', tab: '小雲，離線', plate: '離線', phone: '顯示為離線', pick: '離線', device: '離線中' }
  assert.deepEqual(shown(one(member({ resident: true }))), before)
  assert.deepEqual(shown(one(member())), before)
  assert.deepEqual(shown(one(member({ resident: false, kind: 'desktop', machine: '電腦' }))), before)
})

test('帳號卡的「雲端」欄也寫同一句；在線和常駐的照舊', () => {
  const slot = m => {
    const devices = buildDeviceTree({ friends: [one(m)], selfNode: 'ME' })
    return accountCloudSlot(devices, 'claude', 'a@x.y', [{ node: 'CL', label: '雲端甲' }])?.text
  }
  assert.equal(slot(member({ resident: false })), ON_TASK_TEXT)
  assert.equal(slot(member({ resident: true })), '已配對，目前離線')
  assert.equal(slot(member()), '已配對，目前離線')
  assert.equal(slot(member({ resident: false }, true)), '已連線')
})

test('名單還沒讀到、或這次名單沒有它：不沿用上次的，也不寫進存檔', () => {
  const f = one(member({ resident: false }))
  assert.equal('onTask' in savedFriendOf(f), false)
  assert.equal(shown(merge([f], [])[0]).list, '(離線)')
  const later = merge([f], [member({ resident: true })])[0]
  assert.equal(shown(later).list, '(離線)', '改報常駐之後就不再寫')
})

test('走真的名單讀取：離線不常駐會標上，改報常駐或這次沒列到就拿掉', async () => {
  let members = [member({ resident: false })]
  const core = new AsnCore({
    transport: { list: async () => ({ members }), avatar: async () => null, partnerAvatar: async () => null, readSync: async () => ({ marks: [] }) },
    store: { load: async () => null, save: async () => {} }, selfNode: 'ME', windowName: '測試機',
  })
  const read = async () => { await core.refreshRoster(); return shown([...core.friends.values()][0]).list }
  assert.equal(await read(), `(${ON_TASK_TEXT})`)
  members = [member({ resident: true })]
  assert.equal(await read(), '(離線)')
  members = [member({ resident: false })]
  assert.equal(await read(), `(${ON_TASK_TEXT})`)
  members = [member({ resident: false }, true)]
  assert.equal(await read(), '')
  members = []
  await core.refreshRoster()
  assert.ok([...core.friends.values()].every(f => f.onTask === false))
})

test('電腦名單的兩處都把這個值交給同一支函式', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /statusNote\(c\.status, c\.onTask\)/)
  assert.match(html, /statusNote\(x\.friend\.status, x\.friend\.onTask\)/)
  assert.doesNotMatch(html, /statusNote\([\w.]+\)/)
})

test('這次名單讀不到：先不寫這句，讀回來再寫', async () => {
  let broken = false
  const core = new AsnCore({
    transport: { list: async () => { if (broken) throw new Error('HTTP 503'); return { members: [member({ resident: false })] } }, avatar: async () => null, partnerAvatar: async () => null, readSync: async () => ({ marks: [] }) },
    store: { load: async () => null, save: async () => {} }, selfNode: 'ME', windowName: '測試機', log: () => {},
  })
  const read = async () => { await core.refreshRoster(); return shown([...core.friends.values()][0]).list }
  assert.equal(await read(), `(${ON_TASK_TEXT})`)
  broken = true
  assert.equal(await read(), '(離線)')
  broken = false
  assert.equal(await read(), `(${ON_TASK_TEXT})`)
})

test('這句話只在字串表寫一次，換語言會跟著換', () => {
  assert.equal(t('partner.on_task'), ON_TASK_TEXT)
  const root = new URL('../../ui/', import.meta.url)
  const hits = fs.readdirSync(root, { recursive: true }).map(String).filter(p => /\.(mjs|js|html)$/.test(p) && !/vendor|node_modules/.test(p))
    .filter(p => fs.readFileSync(new URL(p.split('\\').join('/'), root), 'utf8').includes(ON_TASK_TEXT))
  assert.deepEqual(hits.map(p => p.split('\\').join('/')), ['lib/i18n/catalog.mjs'])
  const f = one(member({ resident: false }))
  try {
    setLang('en')
    assert.equal(shown(f).list, `(${t('partner.on_task')})`)
    assert.notEqual(shown(f).list, `(${ON_TASK_TEXT})`)
  } finally { setLang(DEFAULT_LANG) }
})
