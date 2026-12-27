import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { ROOT, capsOf, checkContract, gapsOf, loadVendors, readRepoText } from '../helpers/vendor-contract.mjs'
import { OPS, WAKE_ENGINES, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { MUSE_CODE_ENGINE } from '../../ui/lib/partner/partner-vendor.mjs'

const data = loadVendors()
const copy = () => structuredClone(data)
const WORKS = ['done', 'partial']
const works = (vendor, route, id) => WORKS.includes(capsOf(data, vendor, route)[id].status)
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
    [d => { d.vendors.deepseek.routes.local.items.terminal = { status: 'done' } }, /deepseek\.json 的 local 沒有終端畫面，「terminal」要寫 na/],
    [d => { d.vendors.deepseek.routes.local.items.answer = { status: 'na', why: '沒有畫面' } }, /「answer」沒有終端畫面也做得到，不能寫 na/],
    [d => { delete d.vendors.grok.routes.local.items['secret-read'] }, /grok\.json 的 local 少了「secret-read」/],
    [d => { d.vendors.deepseek.routes.local.items['folder-limit'] = { status: 'na', why: '沒有畫面' } }, /「folder-limit」沒有終端畫面也做得到，不能寫 na/],
    [d => { delete d.shared.pi.items.handover }, /routes\/pi\.json 少了「handover」/],
  ]
  for (const [spoil, want] of broken) {
    const d = copy()
    spoil(d)
    assert.match(checkContract(d).join('\n'), want)
  }
})

test('#1917 安全的兩項要有證據：寫好了或部分能用，都要指得到那支測試', () => {
  const told = cap => {
    const d = copy()
    d.vendors.grok.routes.local.items['folder-limit'] = cap
    return checkContract(d).join('\n')
  }
  const real = 'app/test/ui/vendor-contract-1917.test.mjs#安全的兩項要有證據'
  assert.match(told({ status: 'done' }), /grok\.json 的 local 的「folder-limit」要在 proof 寫/)
  assert.match(told({ status: 'partial', why: '事後才發現' }), /要在 proof 寫/)
  assert.match(told({ status: 'done', proof: 'app/test/ui/no-such.test.mjs#x' }), /proof 找不到檔案/)
  assert.match(told({ status: 'done', proof: 'app/test/ui/partner-state-4485.test.mjs#沒有這一支' }), /裡沒有「沒有這一支」/)
  assert.equal(told({ status: 'done', proof: real }), '')
  assert.equal(told({ status: 'done', proof: real, exceptions: ['照你的設定：自己加的可寫資料夾', '由程式自己決定：自動審查'] }), '')
  for (const bad of [['自動審查'], '由程式自己決定：', [null]]) assert.match(told({ status: 'done', proof: real, exceptions: bad }), /exceptions 每一條要用/)
  assert.equal(told({ status: 'cannot', why: '它不問，也改不回來' }), '')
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
  assert.match(got, /slash\.rs 裡沒有 no_such_fn/)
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
  for (const [vendor, route, tool] of [['claude', 'local', 'claude'], ['codex', 'local', 'codex'], ['gemini', 'local', 'agy'], ['grok', 'local', 'grok'], ['muse', 'local', 'muse'], ['deepseek', 'local', 'deepseek'], ['minimax', 'local', 'minimax'], ['deepseek', 'pi', 'pi']]) {
    assert.equal(tools.find(t => t.id === tool)?.install.kind === 'verified', works(vendor, route, 'install'), tool)
  }
})

test('#1917 表上寫的要和遠端開窗放行的廠牌、開的時候選型號的廠牌一樣', () => {
  const allowed = body(code('app/src-tauri/src/bridge/launcher.rs'), 'remote_allowed')
  for (const [vendor, route, name] of [['claude', 'local', 'claude'], ['codex', 'local', 'codex'], ['gemini', 'local', 'gemini'], ['grok', 'local', 'grok'], ['muse', 'local', MUSE_CODE_ENGINE], ['deepseek', 'local', 'deepseek'], ['minimax', 'local', 'minimax'], ['deepseek', 'pi', 'pi']]) {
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

test('#1917 換班的流程只有一份：Claude 也走 handover_with，別處不另寫一條請前任寫交接', () => {
  const rs = code('app/src-tauri/src/bridge/partner_ops/handover.rs')
  assert.match(rs, /self\.handover_with\(op, &ClaudeSide/)
  assert.doesNotMatch(code('app/src-tauri/src/bridge/partner_ops/resume_ops.rs'), /ask_handoff_text|wait_for_handoff/)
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
  const run = spawnSync(process.execPath, [path.join(ROOT, 'app/test/tools/vendor-gaps.mjs'), 'codex', '--all'], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /｜rename｜改名/)
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'app/test/tools/vendor-gaps.mjs'), '沒這家'], { encoding: 'utf8' }).status, 1)
})
