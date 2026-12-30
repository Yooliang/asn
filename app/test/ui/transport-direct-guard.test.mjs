import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BARE, DIRECT_NAMES, UPDATE_CMD, addedSinceBase, compareDirect, countDirect, forbiddenUses, readBaseline, scanDirect, shrinkBaseline, totalOf,
} from '../../../ci/transport-direct.mjs'
import { desktopExtras } from '../../ui/lib/core/tauri.mjs'
import { DEFAULT_IMPLS, DESKTOP_ONLY_METHODS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { barSlots } from '../../ui/lib/chat/actionbar.mjs'
import { createModelSwitcher } from '../../ui/lib/launch/model-switch.mjs'
import { loadOpsContext } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { runArchive } from '../../ui/lib/partner/archive.mjs'
import { runSince } from '../../ui/lib/usage/usage-since.mjs'
import { closeTermRun } from '../../ui/lib/term/term-chat.mjs'
import { createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { createTermPoller } from '../../ui/lib/term/term-panel.mjs'
import { loadEnvNotice } from '../../ui/lib/notice/env-notice.mjs'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GOLDEN_GIT = 'app/test/golden/transport-direct-baseline.json'
const DOC = path.join(root, '..', 'docs', '唯一出口.md')

const scan = scanDirect()
const baseline = readBaseline()

const fmt = list => list.map(x => `${x.file} ${x.method}：基準 ${x.base}，現在 ${x.now}`).join('\n')

test('#3185 4-5 前提：掃得到足夠的檔與直送點，基準檔形狀正確（否則守門是空的）', () => {
  assert.ok(scan.scanned >= 200, `只掃到 ${scan.scanned} 個畫面程式檔`)
  assert.equal(totalOf(baseline), 0, '基準已歸零，不准再長回來')
  const keys = Object.keys(baseline)
  assert.deepEqual(keys, [...keys].sort(), '基準檔的檔名鍵要排序')
  for (const [f, o] of Object.entries(baseline)) {
    assert.ok(fs.existsSync(path.join(root, 'ui', f)), `${f}：檔案已不存在（搬檔請同步改基準鍵，數字不准變大），請執行 ${UPDATE_CMD}`)
    assert.deepEqual(Object.keys(o), Object.keys(o).sort(), `${f}：方法鍵要排序`)
    for (const [m, n] of Object.entries(o)) assert.ok(Number.isInteger(n) && n > 0, `${f} ${m}：次數要是正整數`)
  }
})

test('#3185 4-5 棘輪（不准增加）：沒有新檔、新方法、次數增加；要用電腦專屬傳輸請改走 transportsFor', () => {
  const { worse } = compareDirect(baseline, scan.files)
  assert.deepEqual(worse, [], `不准再新增直送電腦 transport 的點（新檔、新方法、次數增加都算；不要加進基準）：\n${fmt(worse)}`)
})

test('#3185 4-5 棘輪（只准減少）：基準裡的點都還在；已搬走或減少的要更新基準', () => {
  const { better } = compareDirect(baseline, scan.files)
  assert.deepEqual(better, [], `這些直送點已減少，請執行 ${UPDATE_CMD} 更新基準（並同步 docs/唯一出口.md）：\n${fmt(better)}`)
})

test('#3185 4-5 禁止的拿法：import * as、動態 import、再匯出 tauri.mjs 都不准（現在 0 處）', () => {
  assert.deepEqual(scan.forbidden, [], '這些拿法會讓掃描看不到 transport 的用法')
})

test('#3185 4-5 基準檔只准刪不准加：必須是 PR base（或本機 origin/main）上基準檔的子集（該處還沒有基準檔時略過）', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const base = JSON.parse(showAt(root, ref, GOLDEN_GIT)).files
  assert.deepEqual(addedSinceBase(base, baseline), [], '基準檔只准減少：這些是這張 PR 加進基準的。新的電腦直送請改走 transportsFor，不要放進基準')
})

test('#3185 4-5 點名：基準裡每個具名方法都要出現在 docs/唯一出口.md「依平台能力挑傳輸」那一列', () => {
  const rows = fs.readFileSync(DOC, 'utf8').split(/\r?\n/).filter(l => l.startsWith('| 依平台能力挑傳輸'))
  assert.equal(rows.length, 1, 'docs/唯一出口.md 要正好有一列「依平台能力挑傳輸」')
  const names = [...new Set(Object.values(baseline).flatMap(o => Object.keys(o)))].filter(m => m !== BARE)
  // 整字比對：termAdopt 不能靠 termAdoptCandidates 蒙混過去
  const missing = names.filter(m => !new RegExp(String.raw`(?<![\w])${m}(?![\w])`).test(rows[0]))
  assert.deepEqual(missing, [], '這些仍直送的方法沒在那一列被點名，請補進 docs/唯一出口.md')
})

test('#3185 4-5 自證：掃描器的計法（註解、帶 transport 的檔名、別名、解構、多行 import、html）', () => {
  const imp = "import { desktopExtras } from '../../lib/core/tauri.mjs'\n"
  assert.deepEqual(countDirect(imp + 'desktopExtras.a(); desktopExtras?.b(); desktopExtras.a()'), { a: 2, b: 1 })
  assert.deepEqual(countDirect(imp + '// desktopExtras.foo()\n/* desktopExtras.bar() */\nx()'), {}, '註解不算')
  assert.deepEqual(countDirect(imp + "import { x } from './ops-transport.mjs'\nopsTransport.y()"), {}, '檔名裡的 transport 不算')
  assert.deepEqual(countDirect(imp + 'f({ ...desktopExtras }); x.desktopExtras.a()'), { [BARE]: 1 }, '整包展開也算，別的物件的同名欄位不算')
  assert.deepEqual(countDirect(imp + 'const t = desktopExtras\nconst { piModels } = desktopExtras\nf({ desktopExtras, a })'), { [BARE]: 3 })
  assert.deepEqual(countDirect("import { a,\n  desktopExtras as T,\n  b } from '../lib/core/tauri.mjs'\nT.x(); desktopExtras.nope()"), { x: 1 }, '別名只認別名')
  assert.deepEqual(countDirect('desktopExtras.x()'), {}, '沒 import 的 .mjs 不算')
  assert.deepEqual(countDirect('<a :api="transport" :f="transport.piModels" :g="mailTransport.send" :h="desktopExtras.launch">', 'p.html'), { [BARE]: 1, piModels: 1, send: 1, launch: 1 })
  assert.deepEqual(countDirect("import { invoke } from '../../lib/core/tauri.mjs'\ndesktopExtras.x()"), {}, '只 import 別的不算')
})

test('#1916 自證：兩包各自、一起、帶別名、分兩行匯入都數得到', () => {
  assert.deepEqual(DIRECT_NAMES, ['mailTransport', 'desktopExtras'])
  for (const name of DIRECT_NAMES) assert.deepEqual(countDirect(`import { ${name} } from '../../lib/core/tauri.mjs'\n${name}.a(); f(${name})`), { a: 1, [BARE]: 1 }, name)
  assert.deepEqual(countDirect("import { mailTransport, desktopExtras } from '../../lib/core/tauri.mjs'\nmailTransport.send(); desktopExtras.launch()"), { send: 1, launch: 1 })
  assert.deepEqual(countDirect("import { mailTransport as M, desktopExtras as D } from '../../lib/core/tauri.mjs'\nM.send(); D.launch(); mailTransport.nope()"), { send: 1, launch: 1 })
  assert.deepEqual(countDirect("import { mailTransport } from '../../lib/core/tauri.mjs'\nimport { desktopExtras } from '../../lib/core/tauri.mjs'\nmailTransport.send(); desktopExtras.launch()"), { send: 1, launch: 1 })
})

test('#3185 4-5f 字串或正規式裡的 /* 與 // 不會把後面的程式當註解吃掉', () => {
  const imp = "import { desktopExtras } from '../../lib/core/tauri.mjs'\n"
  assert.deepEqual(countDirect(imp + "const accept = 'image/*'\ndesktopExtras.a()\n/* x */"), { a: 1 })
  assert.deepEqual(countDirect(imp + "const u = 'x //y'; desktopExtras.b()\nconst r = /\\/*/; desktopExtras.c()\n/* x */"), { b: 1, c: 1 })
})

test('#3185 4-5f 終端清單輪詢與環境提示改拿 desktopOnly.localTerm，不再整個交出 transport', async () => {
  const read = f => fs.readFileSync(path.join(root, 'ui', 'pages', 'list', f), 'utf8')
  assert.match(read('ads-terms.mjs'), /createTermPoller\(\{\s*transport: localTermApi,/)
  assert.equal(read('buddy-menu.mjs').match(/loadEnvNotice\(localTermApi\)/g)?.length, 2)
  for (const n of ['termList', 'termStatus', 'termEnvNotice']) assert.ok(DESKTOP_ONLY_METHODS.localTerm.includes(n), n)
  const polled = []
  createTermPoller({ transport: undefined, onUpdate: () => polled.push('update'), onError: e => polled.push(typeof e), setTimer: () => 0, clearTimer: () => {} })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(polled, ['string'], '手機沒有 localTerm：輪詢走 onError，不丟例外')
  assert.equal(await loadEnvNotice(undefined), '')
})

test('#3185 pi 的呼叫走 desktopOnly.piLocal；手機拿到的是空的、不丟錯', () => {
  const read = f => fs.readFileSync(path.join(root, 'ui', 'pages', f), 'utf8')
  for (const f of ['list/list.js', 'list/partner-dialog.mjs', 'onboard/onboard.js']) assert.match(read(f), /piLocalApi\.pi(Setup\w+|Models|Providers)\(/, f)
  assert.match(read('list/list.html'), /\? piLocalApi\?\.piModels :/)
  assert.match(read('list/ops-transport.mjs'), /piLocal: piLocalApi, deskAsk: deskAskApi, taskManager: taskManagerApi, accountSwitch: accountSwitchApi, chatBar: chatBarApi \} = picked\.desktopOnly \?\? \{\}/)
  assert.match(read('onboard/onboard.js'), /transportsFor\(caps\)\.desktopOnly \?\? \{\}/)
  assert.deepEqual(DESKTOP_ONLY_METHODS.piLocal, ['piSetupStatus', 'piSetupInstall', 'piSetupRemove', 'piModels', 'piProviders'])
  assert.equal(transportsFor(capsAndroid).desktopOnly, null)
})

test('#3185 桌面提問走 desktopOnly.deskAsk；手機拿到的是空的、不丟錯', () => {
  const read = f => fs.readFileSync(path.join(root, 'ui', 'pages', f), 'utf8')
  assert.match(read('list/use-desk-ask.mjs'), /offer: deskAskApi\?\.partnerAskOffer \?\? \(async \(\) => null\), choose: deskAskApi\?\.partnerAskChoose \?\? \(async \(\) => null\)/)
  assert.match(read('list/use-desk-ask.mjs'), /import \{ deskAskApi, opDialogApi \} from '\.\/ops-transport\.mjs'/)
  assert.match(read('chat/chat.js'), /offer: deskAskApi\?\.partnerAskOffer \?\? \(async \(\) => null\), choose: deskAskApi\?\.partnerAskChoose \?\? \(async \(\) => null\)/)
  assert.match(read('chat/chat.js'), /deskAsk: deskAskApi, chatBar: chatBarApi \} = transportsFor\(caps\)\.desktopOnly \?\? \{\}/)
  assert.match(read('list/ops-transport.mjs'), /deskAsk: deskAskApi, taskManager: taskManagerApi, accountSwitch: accountSwitchApi, chatBar: chatBarApi \} = picked\.desktopOnly \?\? \{\}/)
  assert.deepEqual(DESKTOP_ONLY_METHODS.deskAsk, ['partnerAskOffer', 'partnerAskChoose'])
  assert.equal(transportsFor(capsAndroid).desktopOnly, null)
})

test('#3185 夥伴提醒走 desktopOnly；手機拿到的是空的、不丟錯', () => {
  const src = fs.readFileSync(path.join(root, 'ui', 'pages', 'list', 'buddy-menu.mjs'), 'utf8')
  assert.match(src, /import \{[^}]*\bpartnerNoticeApi\b[^}]*\} from '\.\/ops-transport\.mjs'/)
  assert.match(src, /partnerNoticeApi\?\.partnerNoticesActive\(\)/)
  assert.match(src, /authStatus: \(\) => authApi\.status\(\)/)
  assert.doesNotMatch(src, /(?:transport|mailTransport|desktopExtras)\.(partnerConsole\w+|partnerNotices\w*|authStatus)\b/)
  assert.equal(DESKTOP_ONLY_METHODS.partnerConsole, undefined)
  assert.ok(DESKTOP_ONLY_METHODS.partnerNotice.includes('partnerNoticesActive'))
  assert.equal(transportsFor(capsAndroid).desktopOnly, null)
})

test('#3185 PR-C 工作管理員、關閉終端、帳號切換改拿窄介面：電腦指令不變，手機外殼下是空的、不丟錯', async () => {
  const read = f => fs.readFileSync(path.join(root, 'ui', 'pages', 'list', f), 'utf8')
  assert.match(read('chat-open.mjs'), /createTaskManager\(\{ api: taskManagerApi,/)
  assert.match(read('chat-open.mjs'), /import \{ taskManagerApi \} from '\.\/ops-transport\.mjs'/)
  assert.match(read('ads-terms.mjs'), /closeTermRun\(localTermApi, row\)/)
  assert.match(read('use-devices-voice.mjs'), /transport: accountSwitchApi,/)
  assert.match(read('use-devices-voice.mjs'), /import \{ accountSwitchApi \} from '\.\/ops-transport\.mjs'/)
  for (const f of ['chat-open.mjs', 'ads-terms.mjs', 'use-devices-voice.mjs']) assert.doesNotMatch(read(f), /import \{[^}]*\b(?:transport|mailTransport|desktopExtras)\b[^}]*\} from '[^']*core\/tauri\.mjs'/, f)
  assert.deepEqual(DESKTOP_ONLY_METHODS.accountSwitch, ['accountSwitch'])
  assert.ok(['taskManagerList', 'termStop', 'taskManagerRestartAsn', 'taskManagerRestartMux', 'compactHandoffRequest', 'partnerOp', 'partnerOps'].every(m => DESKTOP_ONLY_METHODS.taskManager.includes(m)))
  const d = transportsFor(capsDesktop).desktopOnly
  assert.equal(d.taskManager, desktopExtras)
  assert.equal(d.accountSwitch, desktopExtras)
  const { taskManager, accountSwitch, localTerm } = transportsFor(capsAndroid).desktopOnly ?? {}
  assert.deepEqual([taskManager, accountSwitch, localTerm], [undefined, undefined, undefined])
  assert.deepEqual(await closeTermRun(localTerm, { id: '7' }), { ok: false, error: '這台裝置沒有本機終端，不能關閉終端' })
  const stops = []
  assert.deepEqual(await closeTermRun({ termStop: async q => { stops.push(q) } }, { id: '7' }), { ok: true, error: '' })
  assert.deepEqual(stops, [{ id: '7' }])
  const logs = []
  const mgr = createTaskManager({ api: taskManager, getFriends: () => [], getSelfNode: () => 'N', getOpsCtx: () => null, setTimer: () => 0, clearTimer: () => {}, log: m => logs.push(m), state: { open: false } })
  mgr.open()
  await new Promise(r => setImmediate(r))
  assert.equal(mgr.view().error.length > 0, true, '手機沒有工作管理員：畫面給白話錯誤')
  assert.equal(logs.length, 1, '原文進 log')
  const accounts = createAccountsUi({ invoke: async () => null, transport: accountSwitch, reactive: x => x, sleep: async () => {}, log: () => {} })
  await accounts.switchRow({ vendor: 'claude', email: 'a@x.test', node: 'H', label: '本機', self: true })
  assert.match(JSON.stringify(accounts.state.rowSwitch), /這台裝置沒有本機帳號，不能在這裡切換/)
})

test('#3185 PR-D1 聊天窗上方功能列改拿 chatBar 窄介面：電腦指令不變，手機外殼下是空的、功能列各處給白話說明', async () => {
  const readUi = f => fs.readFileSync(path.join(root, 'ui', 'pages', f), 'utf8')
  assert.match(readUi('chat/chat.html'), /:agent-api="chatBarApi"/)
  assert.match(readUi('chat/chat.js'), /deskAsk: deskAskApi, chatBar: chatBarApi \} = transportsFor\(caps\)\.desktopOnly \?\? \{\}/)
  assert.match(readUi('list/list.html'), /:agent-api="chatBarApi"/)
  assert.match(readUi('list/list.js'), /import \{ chatBarApi, opDialogApi, phoneBarApi, piLocalApi \} from '\.\/ops-transport\.mjs'/)
  assert.doesNotMatch(readUi('chat/chat.js'), /import \{[^}]*\b(?:transport|mailTransport|desktopExtras)\b[^}]*\} from '[^']*core\/tauri\.mjs'/)
  const want = ['subagentsQuery', 'tasksQuery', 'modelSwitchQuery', 'modelSwitchRun', 'claudeTakeoverQuery', 'claudeTakeoverRun', 'partnerRepo', 'partnerUsageSince', 'partnerOp', 'partnerOps', 'partnerArchive', 'authStatus', 'launchers', 'agentModels', 'piModels', 'selfWindowRegister', 'selfWindowDefault']
  assert.deepEqual(DESKTOP_ONLY_METHODS.chatBar, want)
  assert.equal(transportsFor(capsDesktop).desktopOnly.chatBar, desktopExtras)
  const { chatBar } = transportsFor(capsAndroid).desktopOnly ?? {}
  assert.equal(chatBar, undefined)
  const f = { id: 'H/a', partnerId: 'p_00000000000000000004', node: 'H', agent: 'a', nick: 'a', status: 'idle', engine: 'claude' }
  const ctx = { selfNode: 'H', api: Boolean(chatBar), callable: true, subagents: Boolean(chatBar?.subagentsQuery), tasks: Boolean(chatBar?.tasksQuery), ops: { loaded: true, signedIn: true, machines: {} }, manageCount: 0 }
  const slots = Object.fromEntries(barSlots(f, ctx).map(s => [s.key, s]))
  assert.equal(slots.model.ok, false)
  assert.equal(slots.model.reason, '這個畫面不能切換模型')
  assert.equal(slots.window.ok, false)
  assert.equal(slots.window.reason, '這位夥伴沒有可看的終端')
  assert.equal(slots.subs.reason, '這個畫面不能查看')
  const withApi = Object.fromEntries(barSlots(f, { ...ctx, api: true, subagents: true, tasks: true }).map(s => [s.key, s]))
  assert.equal(withApi.model.ok, true)
  const archived = await runArchive(chatBar, f, true)
  assert.deepEqual(archived, { ok: false, text: '這個版本還不能封存，請先更新' })
  const logs = []
  const since = await runSince({ api: chatBar, friend: f, log: m => logs.push(m) })
  assert.equal(since.ok, false)
  assert.equal(logs.length, 1, '原文進 log')
})

test('#3185 PR-D2 基準歸零：夥伴操作對話框與右鍵切換模型改拿窄介面，手機外殼下不爆、給白話說明', async () => {
  const readUi = f => fs.readFileSync(path.join(root, 'ui', f), 'utf8')
  assert.match(readUi('pages/list/list.html'), /:api="opDialogApi"/)
  assert.doesNotMatch(readUi('pages/list/list.html'), /:api="(?:transport|mailTransport|desktopExtras)"/)
  assert.match(readUi('pages/list/ops-transport.mjs'), /export const opDialogApi = chatBarApi \?\? \{ \.\.\.opsApi, \.\.\.launchApi \}/)
  assert.match(readUi('pages/list/buddy-menu.mjs'), /modelSwitcherFor\(modelPick\.friend, \{ selfNode: info\.node, api: opDialogApi, local: chatBarApi \}\)/)
  for (const f of ['pages/list/list.js', 'pages/list/buddy-menu.mjs']) assert.doesNotMatch(readUi(f), /import \{[^}]*\b(?:transport|mailTransport|desktopExtras)\b[^}]*\} from '[^']*core\/tauri\.mjs'/, f)
  assert.match(readUi('lib/partner/partner-ops-ui.mjs'), /typeof props\.api\?\.selfWindowRegister !== 'function'\) \{ st\.error = '這台裝置不能接進收發室/)
  assert.deepEqual(baseline, {})
  const phone = { ...DEFAULT_IMPLS.phone.partnerOps, ...DEFAULT_IMPLS.phone.launch }
  for (const m of ['partnerOp', 'partnerOps', 'partnerArchive', 'launchers']) assert.equal(typeof phone[m], 'function', m)
  const logs = []
  const switcher = createModelSwitcher({ transport: transportsFor(capsAndroid).desktopOnly?.chatBar, log: m => logs.push(m) })
  const found = await switcher.query('p_00000000000000000004')
  assert.equal(found.state, 'none')
  assert.ok(found.reason.length > 0, '給白話原因')
  const ctx = await loadOpsContext({ launchers: async () => [] })
  assert.equal(ctx.loaded, true)
  assert.equal(ctx.signedIn, null)
})

test('#3185 4-5 自證：禁止的拿法會被抓到', () => {
  assert.equal(forbiddenUses("import * as T from '../../lib/core/tauri.mjs'").length, 1)
  assert.equal(forbiddenUses("const m = await import('../../lib/core/tauri.mjs')").length, 1)
  assert.equal(forbiddenUses("export { desktopExtras } from '../../lib/core/tauri.mjs'").length, 1)
  assert.equal(forbiddenUses("// import * as T from './tauri.mjs'").length, 0, '註解不算')
  assert.equal(forbiddenUses("import { invoke } from '../../lib/core/tauri.mjs'").length, 0)
})

test('#3185 4-5 自證：比較與縮減只減不增', () => {
  const base = { 'a.mjs': { x: 2, y: 1 } }
  assert.deepEqual(compareDirect(base, { 'a.mjs': { x: 2, y: 1 } }), { worse: [], better: [] })
  assert.equal(compareDirect(base, { 'a.mjs': { x: 3, y: 1 } }).worse.length, 1, '次數增加')
  assert.equal(compareDirect(base, { 'a.mjs': { x: 2, y: 1, z: 1 } }).worse.length, 1, '新方法')
  assert.equal(compareDirect(base, { 'a.mjs': { x: 2, y: 1 }, 'b.mjs': { x: 1 } }).worse.length, 1, '新檔')
  assert.equal(compareDirect(base, { 'a.mjs': { x: 2 } }).better.length, 1, '基準有現況沒有')
  assert.deepEqual(shrinkBaseline(base, { 'a.mjs': { x: 9, z: 1 } }), { 'a.mjs': { x: 2 } }, '只縮不加')
  assert.deepEqual(addedSinceBase(base, { 'a.mjs': { x: 3 } }), ['a.mjs x：2 → 3'])
})
