import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { makeSettingsApi, makeStore } from '../../ui/lib/core/tauri.mjs'
import { accountMark, chatsOfAccount, leaveLastAccount } from '../../ui/lib/account/account-switch.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const P = 'p_0123456789abcdef0001', Q = 'p_0123456789abcdef0002'
const quiet = { warn: () => {} }
const machine = (node, partner, name) => [{ id: node, name: `${node} 電腦`, agents: [{ partner_id: partner, name, status: 'online', agent_type: 'claude' }] }]

function device() {
  const files = new Map(), writes = []
  const call = async (cmd, { name, text, patch }) => {
    if (cmd === 'store_load') return files.get(name) ?? null
    writes.push(name)
    if (cmd === 'store_save') { files.set(name, text); return null }
    const next = { ...JSON.parse(files.get(name) ?? '{}'), ...patch }
    for (const [k, v] of Object.entries(patch)) if (v === null) delete next[k]
    files.set(name, JSON.stringify(next))
    return null
  }
  const open = name => makeStore(name, makeSettingsApi(call))
  return { files, writes, open, read: name => JSON.parse(files.get(name) ?? 'null') }
}

async function signIn(dev, email, members, { talk = '' } = {}) {
  const me = dev.open('me'), chats = dev.open('chats')
  const mark = await accountMark(async () => ({ email }), quiet)
  const saved = await leaveLastAccount({ me, chats, saved: (await me.load()) ?? {}, mark, ...quiet })
  const core = new AsnCore({
    transport: { list: async () => ({ members }), recv: async () => ({ messages: [] }), receive: async () => [], send: async () => ({ ok: true, id: 'm1' }) },
    store: chatsOfAccount(chats, mark), selfNode: 'PHONE', windowName: '手機', log: () => {},
  })
  await core.start()
  if (talk) await core.send([...core.friends.keys()][0], talk)
  const names = [...core.friends.values()].map(f => f.nick), bodies = [...core.logs.values()].flat().map(m => m.text ?? m.body)
  await core.stop()
  return { saved, names, bodies }
}
const A = { email: 'a@example.com', members: machine('AAAA', P, '甲的秘書') }
const B = { email: 'b@example.com', members: machine('BBBB', Q, '乙的助手') }
const PREFS = { skin: 'line', notify: { toast: false }, uiScale: 125, navTab: 'chats' }
const PERSONAL = { me: { psm: '甲的簽名' }, chatPins: { rev: 3, pins: [{ id: `AAAA/${P}`, at: 5 }], unpinned: [] }, deviceOrder: ['AAAA'], deviceRev: 9, lastChat: `AAAA/${P}` }

test('#7559 換另一個帳號登入：前一個帳號的夥伴、對話、釘選、個人訊息都不留，這支手機的外觀與通知照舊', async () => {
  const dev = device()
  await signIn(dev, A.email, A.members, { talk: '薪資表在桌面' })
  await dev.open('me').save({ ...PREFS, ...PERSONAL })
  const b = await signIn(dev, B.email, B.members)
  assert.deepEqual(b.names, ['乙的助手'])
  assert.deepEqual(b.bodies, [])
  assert.deepEqual(b.saved, PREFS)
  assert.deepEqual(dev.read('me'), PREFS)
  assert.ok(!dev.files.get('chats').includes('薪資表'), '存檔裡也不留')
})

test('#7559 登出再用同一個帳號登入：對話與釘選都還在，大小寫不同也算同一個', async () => {
  const dev = device()
  await signIn(dev, A.email, A.members, { talk: '薪資表在桌面' })
  await dev.open('me').save({ ...PREFS, ...PERSONAL })
  const again = await signIn(dev, 'A@Example.com ', A.members)
  assert.deepEqual(again.bodies, ['薪資表在桌面'])
  assert.deepEqual(again.saved, { ...PREFS, ...PERSONAL })
  assert.deepEqual(dev.read('me'), { ...PREFS, ...PERSONAL })
})

test('#7559 舊版的存檔沒記帳號：這次照舊留著並記下，下次換人才清', async () => {
  const dev = device()
  const old = { friends: [], logs: { [`AAAA/${P}`]: [{ k: 'me', body: '舊的', text: '舊的', t: 1 }] } }
  await dev.open('chats').save(old)
  await dev.open('me').save(PERSONAL)
  assert.deepEqual((await signIn(dev, A.email, A.members)).saved, PERSONAL)
  assert.ok(dev.files.get('chats').includes('舊的'))
  assert.deepEqual((await signIn(dev, B.email, B.members)).saved, {})
  assert.ok(!dev.files.get('chats').includes('舊的'))
})

test('#7559 讀不到是哪個帳號、或電腦版：什麼都不動', async () => {
  const dev = device(), chats = dev.open('chats'), me = dev.open('me')
  const none = await accountMark(async () => { throw new Error('讀不到') }, quiet)
  assert.equal(none, '')
  assert.equal(await accountMark(async () => ({ signed_in: true, email: null }), quiet), '')
  assert.equal(await leaveLastAccount({ me, chats, saved: PERSONAL, mark: none, ...quiet }), PERSONAL)
  assert.equal(chatsOfAccount(chats, none), chats)
  assert.deepEqual(dev.writes, [])
  assert.match(jsSource('ui/pages/list/startup-prefs.mjs'), /const mark = caps\.hostAgents \? '' : await accountMark\(authApi\.status\)/, '電腦版的夥伴跟著電腦走，換帳號不清')
})

test('#7559 清不掉時：畫面照樣不顯示前一個帳號的，存檔不留帳號原文', async () => {
  const dev = device()
  await signIn(dev, A.email, A.members, { talk: '薪資表在桌面' })
  assert.ok(!dev.files.get('chats').includes('example.com'))
  const mark = await accountMark(async () => ({ email: B.email }), quiet)
  const me = { patch: async () => { throw new Error('存不進去') }, save: async () => { throw new Error('存不進去') } }
  assert.deepEqual(await leaveLastAccount({ me, chats: dev.open('chats'), saved: { ...PREFS, ...PERSONAL }, mark, ...quiet }), PREFS)
  assert.equal(await chatsOfAccount(dev.open('chats'), mark).load(), null)
})

test('#7559 接線：名單頁的核心用記了帳號的那份存檔', () => {
  assert.match(jsSource('ui/pages/list/core-roster.mjs'), /transport, store: chatsStore,/)
  assert.match(jsSource('ui/pages/list/startup-prefs.mjs'), /savedMe = await leaveLastAccount\(\{ me: meStore, chats: store\('chats'\), saved: await loadMovedMe\(meStore\), mark \}\)/)
})
