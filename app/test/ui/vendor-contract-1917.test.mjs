import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, capsOf, checkContract, gapsOf, loadVendors, readRepoText } from '../helpers/vendor-contract.mjs'
import { OPS, WAKE_ENGINES, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { MUSE_CODE_ENGINE } from '../../ui/lib/partner/partner-vendor.mjs'

const data = loadVendors()
const copy = () => structuredClone(data)
const WORKS = ['done', 'partial']
const works = (vendor, route, id) => WORKS.includes(capsOf(data, vendor, route)?.[id].status)
const code = p => readRepoText(p).replace(/\r\n/g, '\n')
const body = (text, name) => text.slice(text.indexOf(`fn ${name}(`)).split('\n}\n')[0]

test('#1917 七家都寫齊：每一家、每一種開法、每一項都有狀態，做不到的都有寫原因，指到的檔和函式都在', () => {
  assert.deepEqual(checkContract(data), [])
  assert.deepEqual(data.contract.vendors, ['claude', 'codex', 'gemini', 'grok', 'muse', 'deepseek', 'minimax'])
})

test('#1917 少寫一項、狀態亂寫、沒寫原因、多一家或少一家，都會講出是哪一家哪一項', () => {
  const broken = [
    [d => { delete d.vendors.codex.routes.local.items.rename }, /codex\.json 的 local 少了「rename」/],
    [d => { d.vendors.grok.routes.local.items.close.status = '應該可以' }, /grok\.json 的 local 的「close」沒寫狀態/],
    [d => { d.vendors.codex.routes.local.items.rename = { status: 'todo' } }, /codex\.json 的 local 的「rename」是「還沒做」，要寫 why/],
    [d => { d.vendors.gemini.routes.local.items.dance = { status: 'done' } }, /沒定義的項目「dance」/],
    [d => { delete d.vendors.minimax }, /對不上/],
    [d => { delete d.vendors.muse.routes.pi }, /muse\.json 的 pi 沒寫/],
    [d => { d.vendors.muse.routes.pi = { supported: false, why: '' } }, /muse\.json 的 pi 不支援，要寫 why/],
    [d => { Object.assign(d.vendors.minimax.routes.local, { window: false }).items.terminal = { status: 'done' } }, /minimax\.json 的 local 沒有終端畫面，「terminal」要寫 na/],
    [d => { Object.assign(d.vendors.minimax.routes.local, { window: false }).items.answer = { status: 'na', why: '沒有畫面' } }, /「answer」沒有終端畫面也做得到，不能寫 na/],
    [d => { d.vendors.muse.routes.pi = { supported: false, status: 'done', why: '接不上' } }, /muse\.json 的 pi 整種開法用不到時，狀態只能寫 todo、cannot/],
    [d => { d.vendors.grok.routes.local.items.stuck = { status: 'done' } }, /「stuck」是 acp 共用的同一支程式，狀態要一樣：gemini 寫 partial、grok 寫 done/],
    [d => { delete d.shared.pi.items.handover }, /routes\/pi\.json 少了「handover」/],
  ]
  for (const [spoil, want] of broken) {
    const d = copy()
    spoil(d)
    assert.match(checkContract(d).join('\n'), want)
  }
})

test('#1917 經 pi 和雲端共用的項目只准寫一份：各家自己的檔再寫一次會被擋，各家不同的也不准寫進共用檔', () => {
  const twice = copy()
  twice.vendors.deepseek.routes.pi.items.handover = { status: 'done' }
  assert.match(checkContract(twice).join('\n'), /deepseek\.json 的 pi 的「handover」是共用的，只能改 routes\/pi\.json/)
  const wrong = copy()
  wrong.shared.pi.items.quota = { status: 'done' }
  assert.match(checkContract(wrong).join('\n'), /routes\/pi\.json 的「quota」各家不同/)
})

test('#1917 定義指到的檔搬走、函式改名，會紅', () => {
  const d = copy()
  d.contract.items[0].plug = ['shared/沒有這個檔.json', 'app/src-tauri/src/bridge/slash.rs#no_such_fn']
  const got = checkContract(d).join('\n')
  assert.match(got, /找不到檔案 shared\/沒有這個檔\.json/)
  assert.match(got, /slash\.rs 裡沒有定義 no_such_fn/)
})

const machines = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] }, online: true }] })
const ctx = { machines, loaded: true, signedIn: true, asn: {} }
const partner = (engine, status = 'online') => ({ id: 'H/甲', partnerId: 'p_00000000000000000002', node: 'H', agent: '甲', nick: '甲', engine, status })
const can = (engine, key) => menuItems(partner(engine, key === 'resume' ? 'offline' : 'online'), ctx).find(i => i.key === key).ok
const MENU = { rename: 'rename', close: 'close', 'switch-model': 'model', handover: 'handover', info: 'info' }

test('#1917 表上寫的要和夥伴選單真的按得動的一樣：改名、關閉、切換模型、換班、詳情', () => {
  const rows = [...['claude', 'codex', 'gemini', 'grok'].map(v => [v, 'local', v]), ['muse', 'local', MUSE_CODE_ENGINE], ...['deepseek', 'minimax'].map(v => [v, 'local', v]), ['deepseek', 'pi', 'pi']]
  for (const [vendor, route, engine] of rows) {
    for (const [id, key] of Object.entries(MENU)) assert.equal(can(engine, key), works(vendor, route, id), `${vendor}（${route}）的「${id}」：表和選單對不上，改了程式要一起改表`)
  }
})

test('#1917 表上寫的要和「叫回來」真的收的引擎一樣', () => {
  for (const [vendor, route, engine] of [['claude', 'local', 'claude'], ['codex', 'local', 'codex'], ['deepseek', 'pi', 'pi']]) {
    assert.equal(WAKE_ENGINES.includes(engine), works(vendor, route, 'resume'), engine)
    assert.equal(can(engine, 'resume'), works(vendor, route, 'resume'), engine)
  }
  for (const [vendor, engine] of [['gemini', 'gemini'], ['grok', 'grok'], ['muse', MUSE_CODE_ENGINE]]) {
    const reopen = menuItems({ ...partner(engine), status: 'stopped' }, ctx).find(i => i.key === 'restart')
    assert.equal(reopen?.ok, works(vendor, 'local', 'resume'), engine)
  }
})

test('#1917 表上寫的要和一鍵安裝的工具目錄一樣', () => {
  const tools = JSON.parse(code('shared/agent-tools.catalog.json')).tools
  for (const [vendor, route, tool] of [['claude', 'local', 'claude'], ['codex', 'local', 'codex'], ['gemini', 'local', 'agy'], ['grok', 'local', 'grok'], ['muse', 'local', 'muse'], ['deepseek', 'local', 'dsh'], ['minimax', 'local', 'mcode'], ['deepseek', 'pi', 'pi']]) {
    assert.equal(['verified', 'npm'].includes(tools.find(t => t.id === tool)?.install.kind), works(vendor, route, 'install'), tool)
  }
})

test('#1917 表上寫的要和遠端開窗放行的廠牌、開的時候選型號的廠牌一樣', () => {
  const adapters = ['gemini/agy.rs', 'grok/adapter.rs'].map(f => code(`app/src-tauri/src/vendors/${f}`))
  const moved = adapters.filter(src => /fn remote_background\(&self\) -> bool \{\s*true/.test(src)).map(src => /fn launch_key[^}]*/.exec(src)[0]).join('')
  const own = /const OWN_PROGRAMS: [^=]+= (\[[\s\S]*?\]);/.exec(code('app/src-tauri/src/launch/profiles.rs'))[1]
  const allowed = body(code('app/src-tauri/src/bridge/launcher.rs'), 'remote_allowed') + moved + own
  for (const [vendor, route, name] of [['claude', 'local', 'claude'], ['codex', 'local', 'codex'], ['gemini', 'local', 'gemini'], ['grok', 'local', 'grok'], ['muse', 'local', MUSE_CODE_ENGINE], ['deepseek', 'local', 'deepseek'], ['minimax', 'local', 'mcode'], ['deepseek', 'pi', 'pi']]) {
    assert.equal(allowed.includes(`"${name}"`), works(vendor, route, 'open-remote'), name)
  }
  for (const [vendor, run] of [['claude', 'term'], ['codex', 'term'], ['gemini', 'acp'], ['grok', 'acp'], ['muse', 'acp'], ['deepseek', 'acp'], ['minimax', 'acp']]) {
    assert.equal(launchModelChoices(vendor, run, { engine: vendor }).show, works(vendor, 'local', 'pick-model'), vendor)
  }
})

test('#1917 定義裡的操作名稱要跟程式收的一樣；還沒接上的列在待接，接上了要拿掉', () => {
  const { items, opsPending } = data.contract
  const known = JSON.parse(`[${/const KNOWN_OPS: \[&str; \d+\] = \[([^\]]+)\]/.exec(code('app/src-tauri/src/bridge/partner_ops.rs'))[1]}]`)
  for (const i of items) for (const op of [i.op, i.escape].filter(Boolean)) assert.ok(known.includes(op) || opsPending.includes(op), `「${i.id}」的操作 ${op} 程式不認得，也沒列在待接`)
  for (const op of opsPending) {
    assert.ok(!known.includes(op) && !OPS.includes(op), `${op} 已經接上了，從 contract.json 的 opsPending 拿掉`)
    assert.ok(items.some(i => i.op === op || i.escape === op), `${op} 沒有哪一項在用`)
  }
})

test('#1917 叫停：操作還沒接上時沒有一家能寫能用；接上之後，選單按得動的才寫能用', () => {
  const pending = data.contract.opsPending.includes('interrupt')
  for (const [vendor, engine] of [['claude', 'claude'], ['codex', 'codex'], ['gemini', 'gemini'], ['grok', 'grok'], ['muse', MUSE_CODE_ENGINE], ['deepseek', 'deepseek'], ['minimax', 'minimax']]) {
    const item = menuItems(partner(engine, 'busy'), ctx).find(i => i.key === 'interrupt')
    const done = capsOf(data, vendor, 'local')?.interrupt.status === 'done'
    if (pending || !item?.ok) assert.equal(done, false, `${vendor} 的「interrupt」：畫面上按不動，不能寫能用`)
  }
})

const HANDOVER_HOME = ['handover.rs', 'handoff_ask.rs', 'handoff_wait.rs']
const asksForHandoff = files => files.filter(([name, text]) => !HANDOVER_HOME.includes(name) && /\b(?:ask_handoff_text|wait_for_handoff|HANDOFF_DETAIL_RULES)\b/.test(text)).map(([name]) => name)

test('#1917 換班的流程只有一份：Claude 也走 handover_with；請前任寫交接的話、等它寫完，整個資料夾別處都不另寫', () => {
  const dir = 'app/src-tauri/src/bridge/partner_ops'
  assert.match(code(`${dir}/handover.rs`), /self\.handover_with\(op, &ClaudeSide/)
  const moved = [...code(`${dir}.rs`).matchAll(/#\[path = "\.\.\/(vendors\/[^"]+)"\]/g)].map(m => m[1])
  assert.ok(moved.includes('vendors/pi/pi_handover.rs'))
  assert.ok(moved.includes('vendors/claude/claude_handover.rs'))
  const here = fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.rs') && !f.endsWith('_tests.rs') && f !== 'tests.rs').map(f => [f, `${dir}/${f}`])
  const files = [...here, ...moved.map(f => [f, `app/src-tauri/src/${f}`])].map(([name, f]) => [name, code(f).replace(/^\s*\/\/.*$/gm, '')])
  assert.ok(files.length > 20)
  assert.deepEqual(asksForHandoff(files), [])
  assert.deepEqual(asksForHandoff([...files, ['codex_new.rs', 'self.wait_for_handoff(op, t, path)']]), ['codex_new.rs'])
})

test('#1917 說明寫的版本和項目數，跟定義檔一樣', () => {
  assert.match(code('docs/design/VENDOR-CONTRACT.md'), new RegExp(`contract\\.json\`，${data.contract.items.length} 項，現在第 ${data.contract.version} 版`))
})

test('#1917 pi 還不會自己回來時表上不能寫好了；會了之後表要跟著改', () => {
  assert.equal(code('app/src-tauri/src/launch/auto_resume.rs').includes('PI_MANUAL'), !works('deepseek', 'pi', 'come-back'))
})

test('#1917 列缺口：看得出哪一家缺哪一項，共用的有標出來；指令印得出來', () => {
  const d = copy()
  d.vendors.codex.routes.local.items.rename = { status: 'todo', why: '還沒寫' }
  d.vendors.codex.routes.local.items['mail-in'] = { status: 'done' }
  d.shared.pi.items.handover = { status: 'todo', why: '還沒寫' }
  const codex = gapsOf(d, { vendor: 'codex' }).filter(r => r.route === 'local').map(r => r.id)
  assert.ok(codex.includes('rename') && !codex.includes('mail-in'))
  assert.equal(gapsOf(d, { vendor: 'minimax' }).find(r => r.route === 'pi' && r.id === 'handover').shared, true)
  const off = gapsOf(copy(), { vendor: 'deepseek' }).filter(r => r.route === 'cloud')
  assert.deepEqual(off.map(r => [r.id, r.status]), [['*', 'cannot']], '整種開法用不到的也要列，不能看起來像沒缺')
  assert.ok(off[0].why)
  const run = spawnSync(process.execPath, [path.join(ROOT, 'app/test/tools/vendor-gaps.mjs'), 'codex', '--all'], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /｜rename｜改名/)
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'app/test/tools/vendor-gaps.mjs'), '沒這家'], { encoding: 'utf8' }).status, 1)
})

test('#9543 pi 的操作與接手只寫在 vendors/pi，共用的 engine_ops 不留第二份', () => {
  const pi = code('app/src-tauri/src/vendors/pi/pi_engine_ops.rs')
  const shared = code('app/src-tauri/src/bridge/partner_ops/engine_ops.rs')
  for (const name of ['execute_pi', 'rename_pi', 'closable_pi', 'close_found_pi', 'close_pi', 'end_pi', 'execute_pi_adopt']) {
    assert.match(pi, new RegExp(`fn ${name}\\(`), `${name} 要在 vendors/pi`)
    assert.doesNotMatch(shared, new RegExp(`fn ${name}\\(`), `${name} 不能留在共用檔`)
  }
  assert.match(pi, /struct ClosablePi/)
  assert.doesNotMatch(shared, /struct ClosablePi/)
  assert.match(code('app/src-tauri/src/bridge/partner_ops.rs'), /#\[path = "\.\.\/vendors\/pi\/pi_engine_ops\.rs"\]/)
})

test('#9663 已合併或已關單的十二項不再寫「還沒進主線」：表上是能用，缺口清單也不再列', () => {
  const landed = [
    ['claude', 'phone-login'], ['claude', 'effort'],
    ['codex', 'phone-login'], ['codex', 'file-in'], ['codex', 'terminal'],
    ['gemini', 'effort'], ['gemini', 'tokens'],
    ['grok', 'context'], ['grok', 'tokens'],
    ['gemini', 'waiting'], ['grok', 'waiting'], ['minimax', 'waiting'],
  ]
  for (const [vendor, id] of landed) {
    const item = capsOf(data, vendor, 'local')[id]
    assert.equal(item.status, 'done', `${vendor} 的「${id}」對應的 PR 已合併或單已關，表上要寫能用`)
    assert.doesNotMatch(item.why ?? '', /還沒進主線|分支已寫好|修正已寫好|一定被擋/, `${vendor} 的「${id}」的 why 還停在還沒落地`)
    assert.ok(!gapsOf(data, { vendor }).some(r => r.route === 'local' && r.id === id), `${vendor} 的「${id}」不該再出現在缺口清單`)
  }
})

test('#1918 雲端共用登記跟主線一致：寄附件已進主線寫能用，直接按同意還沒有就不寫成只差合併', () => {
  for (const vendor of ['claude', 'codex', 'gemini', 'grok']) {
    const items = capsOf(data, vendor, 'cloud')
    assert.equal(items['file-out'].status, 'done', `${vendor} 雲端的「file-out」寄附件已合併，表上要寫能用`)
    assert.doesNotMatch(items['file-out'].why ?? '', /還沒進主線/, `${vendor} 雲端的「file-out」的 why 還停在還沒落地`)
    assert.ok(!gapsOf(data, { vendor }).some(r => r.route === 'cloud' && r.id === 'file-out'), `${vendor} 雲端的「file-out」不該再出現在缺口清單`)
    assert.equal(items.answer.status, 'partial', `${vendor} 雲端的「answer」只能回信，表上要寫部分能用`)
    assert.doesNotMatch(items.answer.why ?? '', /還沒進主線/, `${vendor} 雲端的「answer」的 why 不能寫成只差合併`)
  }
  assert.match(code('plugins/cloud-agent/node/send.mjs'), /--file/, '一對一寄附件的入口要在主線')
  assert.match(code('plugins/cloud-agent/node/room.mjs'), /--file/, '群組寄附件的入口要在主線')
  const ops = code('plugins/cloud-agent/node/ops.mjs')
  assert.match(ops, /op\.op === 'rename'/, '雲端範本要收改名操作')
  assert.doesNotMatch(ops, /op\.op === 'answer'/, '雲端範本還不收直接按同意的操作，登記就不能寫成已寫好')
})
