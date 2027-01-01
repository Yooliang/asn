import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import * as tauri from '../../ui/lib/core/tauri.mjs'
import { MAIL_TRANSPORT_METHODS, pickMailTransport } from '../../ui/lib/core/transport-contract.mjs'
import { createDmState, withPairs } from '../../ui/lib/chat/pair-transport.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, DESKTOP_ONLY_METHODS, TRANSPORT_METHODS, transportsFor } from '../../ui/shells/transports.mjs'

const { mailTransport, desktopExtras } = tauri
const CORE = ['list', 'inbox', 'ack', 'send', 'history', 'sentStatus', 'readSync', 'avatar', 'partnerAvatar', 'setAvatar', 'sendAttachment', 'localWindows']
const RELAY = [...CORE.filter(m => m !== 'localWindows'), 'rooms', 'pair', 'doingWatch']
const EXTRAS = [
  'taskManagerList', 'taskManagerRestartAsn', 'taskManagerRestartMux', 'partnerRepo', 'partnerOp', 'selfWindowDefault', 'selfWindowRegister',
  'partnerOps', 'partnerArchive', 'partnerUsageSince', 'authStatus', 'launch', 'launchers', 'launchCancel', 'accountSwitch', 'cliDetect', 'cliStatus',
  'cliInstall', 'partnerLaunchLocal', 'termEnvNotice', 'partnerAskOffer', 'partnerAskChoose', 'autoResumeStatus', 'partnerNoticesActive', 'partnerNotices', 'missedModels',
  'termList', 'termStatus', 'termRead', 'termSend', 'compactHandoffRequest', 'termStop', 'termAdoptCandidates', 'termAdopt', 'termAdoptUnlock', 'termAnswer',
  'modelSwitchQuery', 'modelSwitchRun', 'claudeTakeoverQuery', 'claudeTakeoverRun', 'subagentsQuery', 'tasksQuery', 'launchCwdCandidates', 'launchCwdBrowse',
  'launchCwdRemove', 'launchCwdAdd', 'launchPrefsGet', 'launchPrefsSet', 'piModels', 'agentModels', 'piProviders', 'piSetupStatus',
  'piSetupInstall', 'piSetupRemove',
]
const sorted = list => [...list].sort()
const src = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const coreWith = transport => new AsnCore({ transport, store: { load: async () => null, save: async () => {} }, selfNode: 'A', windowName: 'w' })

test('#1916 收發信那包剛好 15 個方法，其他電腦功能都不在裡面', () => {
  assert.deepEqual(sorted(Object.keys(mailTransport)), sorted([...RELAY, 'localWindows']))
  assert.equal(tauri.transport, undefined, '舊的混合包不再匯出')
})

test('#1916 原本混在一起的方法拆開後都還在，兩包沒有重複（#9180 拿掉沒人叫的 claudeQuotaState）', () => {
  const was = [...RELAY, 'localWindows', ...EXTRAS]
  assert.equal(new Set(was).size, 69)
  for (const m of was) assert.ok(typeof (mailTransport[m] ?? desktopExtras[m]) === 'function', m)
  assert.deepEqual(Object.keys(desktopExtras).filter(m => m in mailTransport), [])
  assert.equal(desktopExtras.claudeQuotaState, undefined, '沒人叫的包裝不再放回來')
})

test('#1916 電腦的收發信組拿到的就是那一包，其他組拿到的是另一包', () => {
  const { relay, partnerOps, launch, models, desktopOnly } = DEFAULT_IMPLS.desktop
  assert.equal(relay, mailTransport)
  assert.deepEqual(sorted(Object.keys(transportsFor(capsDesktop).relay)), sorted([...RELAY, 'localWindows']))
  for (const [name, group] of Object.entries({ partnerOps, launch, models, ...desktopOnly })) assert.equal(group, desktopExtras, name)
  for (const m of [...Object.values(DESKTOP_ONLY_METHODS).flat(), ...TRANSPORT_METHODS.partnerOps, ...TRANSPORT_METHODS.launch, ...TRANSPORT_METHODS.models]) {
    assert.equal(typeof desktopExtras[m], 'function', m)
    assert.equal(mailTransport[m], undefined, m)
  }
})

test('#1916 核心只認契約上的 12 個方法，多傳的不會被帶進去', () => {
  assert.deepEqual([...MAIL_TRANSPORT_METHODS], CORE)
  assert.ok(Object.isFrozen(MAIL_TRANSPORT_METHODS))
  const everything = { ...mailTransport, ...desktopExtras, termSend: async () => 'x' }
  assert.deepEqual(sorted(Object.keys(coreWith(everything).transport)), sorted(CORE))
  assert.deepEqual(Object.keys(pickMailTransport({ list: async () => 1, send: null, history: 'x', termSend: () => {} })), ['list'])
  assert.deepEqual(pickMailTransport(undefined), {})
})

test('#1916 三種平台照真的接法交給核心，該有的方法都在', () => {
  for (const [caps, want] of [[capsDesktop, CORE], [capsAndroid, CORE.filter(m => m !== 'localWindows')], [capsWeb, CORE.filter(m => m !== 'localWindows')]]) {
    const core = coreWith(withPairs(transportsFor(caps).relay, { dm: createDmState() }))
    assert.deepEqual(sorted(Object.keys(core.transport)), sorted(want))
  }
})

test('#1916 白名單只挑方法，不改參數、回傳和錯誤', async () => {
  const seen = []
  const fake = Object.fromEntries(CORE.map(m => [m, async (...a) => { seen.push([m, a]); return `${m} ok` }]))
  const core = coreWith(fake)
  for (const m of CORE) assert.equal(await core.transport[m](1, 'b', null), `${m} ok`)
  assert.deepEqual(seen, CORE.map(m => [m, [1, 'b', null]]))
  const boom = Object.assign(new Error('白話'), { code: 'web:x' })
  const bad = coreWith(Object.fromEntries(CORE.map(m => [m, async () => { throw boom }])))
  for (const m of CORE) await assert.rejects(bad.transport[m](), e => e === boom, m)
})

test('#1916 核心用到的傳輸方法剛好是契約上的 12 個，也沒有整包交出去', () => {
  const code = src('lib/core/core.mjs')
  assert.deepEqual(sorted(new Set([...code.matchAll(/this\.transport\??\.(\w+)/g)].map(m => m[1]))), sorted(CORE))
  assert.deepEqual(code.match(/this\.transport(?!\??\.\w)/g) ?? [], [], '不准解構或整包傳出去，掃描會看不到')
  assert.deepEqual(code.match(/\{[^{}]*\btransport\b[^{}]*\}\s*=\s*this\b/g) ?? [], [], '不准從核心解構出傳輸')
  const raw = [...code.matchAll(/(?<![\w.'/-])transport\b[^\s,)]*/g)].map(m => m[0])
  assert.deepEqual([...new Set(raw)].sort(), ['transport', 'transport:', 'transport[k]', 'transport[k](...a'], '建構時傳進來的那包只准交給 pickMailTransport 和包逾時')
})

test('#1916 傳輸契約文件的方法表和程式一致', () => {
  const doc = fs.readFileSync(new URL('../../../docs/design/ASNCORE-TRANSPORT.md', import.meta.url), 'utf8')
  const table = doc.split('## 十二個方法')[1].split('\n## ')[0]
  const rows = table.split('\n').filter(l => l.startsWith('| `')).map(l => l.split('|').slice(1, -1).map(c => c.trim()))
  assert.deepEqual(rows.map(r => r[0].replaceAll('`', '')), CORE)
  const timed = /for \(const k of \[([^\]]+)\]\) \{\s*if \(typeof transport\[k\]/.exec(src('lib/core/core.mjs'))[1].match(/\w+/g)
  const wait = { inbox: '120 秒', ack: '120 秒', localWindows: '3 秒' }
  for (const r of rows) {
    const name = r[0].replaceAll('`', '')
    assert.equal(r[5], timed.includes(name) ? wait[name] ?? '60 秒' : '核心不設', name)
    assert.equal(r[4].startsWith('只有電腦'), !TRANSPORT_METHODS.relay.includes(name), name)
  }
})
