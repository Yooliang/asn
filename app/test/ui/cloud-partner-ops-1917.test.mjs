import { test } from 'node:test'
import assert from 'node:assert/strict'
import { managePanelItems, partnerMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { slashCommandOf } from '../../ui/lib/chat/slash.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { MENU_SURFACES, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { REASON, infoRows, menuItems, opFormError } from '../../ui/lib/partner/partner-ops.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { boxView } from '../../ui/lib/notice/ask-box.mjs'
import { optionsView } from '../../ui/lib/notice/perm-ask.mjs'
import { PID } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'

const person = (name, engine = 'claude', extra = {}) => ({ name, partner_id: PID('C', name), status: 'idle', cwd_label: 'cloud', engine, kind: 'window', ...extra })
const cloudMember = (agents, offline = []) => ({ id: 'C', name: '雲端', kind: 'cloud', machine: '雲端代理', agents, offline_agents: offline })
const friendOf = (engine, online = true) => buildFriends([cloudMember(online ? [person('小雲', engine)] : [], online ? [] : [person('小雲', engine, { online: false })])], { selfNode: 'P', selfName: '' })[0]
const ctxOf = (caps, more = {}) => ({ signedIn: true, loaded: true, supported: true, asn: {}, machines: { C: { node: 'C', online: false, launcher: null, caps } }, ...more })
const bare = k => String(k).replace(/^p:/, '')
const everywhere = (f, ctx) => ({ 右鍵: partnerMenuItems(f, ctx), 管理: managePanelItems(f, ctx, []), ...Object.fromEntries(MENU_SURFACES.map(s => [s, buildPartnerMenu(f, ctx, s)])) })

test('雲端夥伴說自己會收指令：每一處選單都多了能按的「詳情」「改名」，沒有灰掉的項目', () => {
  for (const engine of ['claude', 'agent', 'muse']) {
    const f = friendOf(engine)
    for (const [where, items] of Object.entries(everywhere(f, ctxOf({ cloud_presence: 1, partner_ops: 1 })))) {
      assert.deepEqual(items.map(i => bare(i.key)).sort(), ['archive', 'info', 'rename'], `${engine} ${where}`)
      assert.deepEqual(items.filter(i => i.ok === false).map(i => i.key), [], `${engine} ${where}`)
    }
  }
})

test('舊版雲端夥伴不會收指令：選單照舊只有封存，不給按了沒反應的項目', () => {
  for (const caps of [null, { cloud_presence: 1 }]) for (const [where, items] of Object.entries(everywhere(friendOf('claude'), ctxOf(caps)))) assert.deepEqual(items.map(i => bare(i.key)), ['archive'], where)
  assert.ok(menuItems(friendOf('claude'), ctxOf(null)).every(i => i.reason === REASON.cloud))
})

test('雲端夥伴離線、沒登入、網頁版：詳情與改名各自講得出原因', () => {
  const caps = { partner_ops: 1 }
  const why = (f, ctx) => Object.fromEntries(menuItems(f, ctx).filter(i => ['info', 'rename'].includes(i.key)).map(i => [i.key, i.reason]))
  assert.deepEqual(why(friendOf('claude', false), ctxOf(caps)), { info: '雲端夥伴現在不在線', rename: '雲端夥伴現在不在線' })
  assert.deepEqual(why(friendOf('claude'), ctxOf(caps, { signedIn: false })), { info: REASON.needLogin, rename: REASON.needLogin })
  assert.deepEqual(why(friendOf('claude'), ctxOf(caps, { webShell: true })), { info: '', rename: REASON.webRename })
  assert.equal(opFormError(friendOf('claude'), 'rename', { newName: '小雨' }, { ok: true }), '')
})

test('雲端夥伴的詳情：給什麼列什麼，資料夾與開啟時間讀不到就寫讀不到', () => {
  const f = friendOf('claude')
  const values = r => Object.fromEntries(infoRows(r, f).map(x => [x.label, x.value]))
  const full = values({ kind: 'cloud', engine: 'claude', status: 'idle', model: 'm-1', cwd: '/work', started_at: Date.parse('2026-12-27T01:02:03Z'), context: { used: 50, limit: 200 } })
  assert.deepEqual([full['模型'], full['工作資料夾']], ['m-1', '/work'])
  assert.match(full['開啟時間'], /^2026-12-27 /)
  assert.match(full['上下文用量'], /25%/)
  const bareRow = values({ kind: 'cloud', engine: 'claude', status: 'idle' })
  assert.deepEqual([bareRow['工作資料夾'], bareRow['開啟時間']], ['讀不到', '讀不到'])
  assert.equal('工作資料夾' in Object.fromEntries(infoRows({ engine: 'pi' }, { engine: 'pi', node: 'P', agent: 'a' }).map(x => [x.label, x.value])), false, '電腦上的夥伴照舊不列')
})

test('「/」指令的認法和電腦端一樣：路徑、多行、一般的話都不算', () => {
  for (const [text, command] of [['/compact', 'compact'], ['  /model  opus 4  \n', 'model'], ['/plugin:run_x-1 a b', 'plugin:run_x-1']]) assert.equal(slashCommandOf(text), command, text)
  for (const text of ['compact', '請 /compact', '//x', '/', '/ x', '/a b\n/c', '/a\nb', '/中文', '/a.b', '/a;b', '/a\tb', '/a\u2028b', '/home/me/a.txt', `/${'a'.repeat(65)}`, null]) assert.equal(slashCommandOf(text), '', JSON.stringify(text))
})

test('傳「/」指令給雲端夥伴：不送出、留著讓人改，並說原因；一般的話照送，電腦上的夥伴不受影響', async () => {
  const sent = []
  const transport = { send: async m => { sent.push(m.body); return { id: `m${sent.length}` } }, list: async () => ({ members: [cloudMember([person('小雲', 'agent')]), { id: 'H', name: '家用機', kind: 'claude', machine: 'Windows', agents: [person('小克')] }] }), inbox: async () => ({ messages: [] }), ack: async () => ({}), sentStatus: async () => ({ status: [] }) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'P', windowName: '我', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  await core.refreshRoster()
  const all = [...core.friends.values()], cloud = all.find(f => f.node === 'C'), desk = all.find(f => f.node === 'H')
  const r = await core.send(cloud.id, '/compact', { keep: true })
  assert.deepEqual(r, { ok: false, error: '雲端夥伴不會執行「/compact」這種指令，請改用一般的話說。' })
  assert.deepEqual(sent, [])
  assert.equal((await core.send(cloud.id, '請整理一下對話', { keep: true })).ok, true)
  assert.equal((await core.send(desk.id, '/compact', { keep: true })).ok, true)
  assert.deepEqual(sent, ['請整理一下對話', '/compact'])
  core.stop?.()
})

test('詳情的「引擎」：各家經雲端進來都寫正式名稱，不認得的不留小寫', () => {
  const engineOf = engine => infoRows({ kind: 'cloud', engine }, friendOf(engine)).find(x => x.label === '引擎').value
  const want = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', muse: 'Muse', 'muse-code': 'Muse', deepseek: 'DeepSeek', minimax: 'MiniMax', pi: 'Pi', agent: '其他', newone: 'Newone' }
  assert.deepEqual(Object.fromEntries(Object.keys(want).map(e => [e, engineOf(e)])), want)
})

test('詳情列得出正在跑的子代理；沒有就不列這一列', () => {
  const row = subagents => infoRows({ kind: 'cloud', engine: 'claude', subagents }, friendOf('claude')).find(x => x.label === '子代理')?.value
  assert.equal(row([{ id: 'a', kind: 'Explore', description: '查程式' }, { id: 'b', kind: 'Plan', description: '' }, { id: 'c' }]), '3 個在跑：查程式、Plan、沒有寫在做什麼')
  for (const none of [undefined, [], 'x', [null]]) assert.equal(row(none), undefined)
})

test('雲端夥伴在等同意：有請求就在對話裡給按鈕，沒有請求才叫人打字回', () => {
  const f = friendOf('claude'), full = [{ n: 1, label: '同意這一次', kind: 'allow_once' }, { n: 2, label: '拒絕', kind: 'deny' }]
  const cur = { full, options: [], risk: { codes: [], uncertain: true } }
  assert.equal(boxView({ friend: { ...f, awaiting: true, cloudNode: true }, ask: { cur } }).mode, 'choose')
  assert.equal(boxView({ friend: { ...f, awaiting: true, cloudNode: true } }).mode, 'reply')
  assert.deepEqual(optionsView(cur).map(o => [o.n, o.hold]), [[1, true], [2, false]], '看不出風險時同意要按住')
})
