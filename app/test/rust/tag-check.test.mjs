// release/tag_check.mjs（#1892 規格 2.1 job 0）：標籤格式、四處版本、標籤在 main 上、CHANGELOG 第一段。注入式，不跑 git。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cargoLockVersion, cargoTomlVersion, checkTag, main } from '../../../release/tag_check.mjs'
import { loadWorkflow, stepsOf, permsOf } from '../helpers/workflow-model.mjs'

const V = '0.2.37'
const lock = v => `[[package]]\nname = "aho-corasick"\nversion = "1.1.3"\n\n[[package]]\nname = "asn"\nversion = "${v}"\ndependencies = [\n "base64",\n]\n`
const toml = v => `[package]\nname = "asn"\nversion = "${v}"\nedition = "2021"\n\n[dependencies]\nserde = { version = "1" }\n`
const changelog = (v = V, body = '- 新功能：甲（#1）\n') => `# ASN 版本更新記錄\n\n說明\n\n## ${v}（2026-11-21）\n${body}\n## 0.2.36（2026-11-20）\n- 舊\n`
const good = () => ({
  packageJson: JSON.stringify({ name: 'asn', version: V }),
  cargoLock: lock(V),
  cargoToml: toml(V),
  tauriConf: JSON.stringify({ productName: 'ASN', version: V }),
  pluginJson: JSON.stringify({ name: 'asn', version: V }),
  changelog: changelog(),
})
const onMain = { isAncestorOfMain: () => true }
const offMain = { isAncestorOfMain: () => false }
const run = (tag, files = good(), git = onMain) => checkTag({ tag, files, git })
const fails = (r, re) => { assert.equal(r.ok, false); assert.ok(r.problems.some(p => re.test(p)), r.problems.join('\n')) }

test('版本一致、標籤在 main、CHANGELOG 合格：通過', () => {
  const r = run(`v${V}`)
  assert.deepEqual(r, { ok: true, version: V, problems: [] })
})

test('package.json 版本不同：失敗，且指名檔案', () => {
  fails(run(`v${V}`, { ...good(), packageJson: JSON.stringify({ version: '0.2.36' }) }), /package\.json.*0\.2\.36/)
})

test('Cargo.lock 的 asn 版本不同：失敗；別的套件版本相同不能蒙混', () => {
  // 壞例子：舊的寫法若只抓檔內第一個 version，會被別的套件騙過
  const files = { ...good(), cargoLock: `[[package]]\nname = "other"\nversion = "${V}"\n\n[[package]]\nname = "asn"\nversion = "0.2.36"\n` }
  fails(run(`v${V}`, files), /Cargo\.lock.*0\.2\.36/)
})

test('Cargo.lock 沒有 asn 套件、或有兩段：失敗', () => {
  fails(run(`v${V}`, { ...good(), cargoLock: '[[package]]\nname = "x"\nversion = "0.2.37"\n' }), /Cargo\.lock/)
  fails(run(`v${V}`, { ...good(), cargoLock: lock(V) + lock(V) }), /Cargo\.lock/)
})

test('tauri.conf.json 與 Cargo.toml 版本不同：各自失敗', () => {
  fails(run(`v${V}`, { ...good(), tauriConf: JSON.stringify({ version: '0.2.36' }) }), /tauri\.conf\.json/)
  fails(run(`v${V}`, { ...good(), cargoToml: toml('0.2.36') }), /Cargo\.toml/)
})

test('外掛 plugin.json 版本不同、或讀不到：失敗', () => {
  fails(run(`v${V}`, { ...good(), pluginJson: JSON.stringify({ version: '0.2.36' }) }), /plugin\.json/)
  fails(run(`v${V}`, { ...good(), pluginJson: '' }), /讀不到.*plugin\.json/)
})

test('Cargo.toml 的 version 只認 [package] 區塊，依賴的 version 不算', () => {
  assert.equal(cargoTomlVersion('[dependencies]\nserde = { version = "9" }\nversion = "9.9.9"\n[package]\nname = "asn"\nversion = "1.2.3"\n'), '1.2.3')
  assert.equal(cargoTomlVersion('[dependencies]\nversion = "9.9.9"\n'), null)
  assert.equal(cargoLockVersion('x'), null)
})

test('CRLF 的 Cargo.lock／Cargo.toml 也讀得到（本機 autocrlf）', () => {
  const crlf = s => s.replace(/\n/g, '\r\n')
  assert.deepEqual(run(`v${V}`, { ...good(), cargoLock: crlf(lock(V)), cargoToml: crlf(toml(V)), changelog: crlf(changelog()) }).problems, [])
})

test('標籤格式：四段、-rc、缺 v、大寫 V、多餘字元都失敗，不看檔案', () => {
  for (const t of ['v0.2.37.1', 'v0.2.37-rc1', 'v99999.0.0', 'v0.00000.1', '0.2.37', 'V0.2.37', 'v0.2', 'v0.2.37 ', 'refs/tags/v0.2.37', '', undefined, null]) {
    const r = run(t)
    assert.equal(r.ok, false, String(t))
    assert.equal(r.version, null)
    assert.match(r.problems[0], /標籤格式/)
  }
})

test('標籤 commit 不在 main：失敗；git 函式拋錯也當不在', () => {
  fails(run(`v${V}`, good(), offMain), /origin\/main/)
  fails(run(`v${V}`, good(), { isAncestorOfMain: () => { throw new Error('x') } }), /origin\/main/)
  // 只接受嚴格的 true
  fails(run(`v${V}`, good(), { isAncestorOfMain: () => 'yes' }), /origin\/main/)
})

test('git 函式收到的是標籤', () => {
  const seen = []
  run(`v${V}`, good(), { isAncestorOfMain: t => (seen.push(t), true) })
  assert.deepEqual(seen, [`v${V}`])
})

test('CHANGELOG：第一段版本不同、標題格式錯、沒有內容、沒有段落：失敗', () => {
  fails(run(`v${V}`, { ...good(), changelog: changelog('0.2.36') }), /CHANGELOG.*0\.2\.36/)
  fails(run(`v${V}`, { ...good(), changelog: `## ${V}\n- 沒日期\n` }), /標題/)
  fails(run(`v${V}`, { ...good(), changelog: changelog(V, '\n說明文字不是條列\n') }), /沒有條列內容/)
  fails(run(`v${V}`, { ...good(), changelog: '# 只有標題\n' }), /沒有任何/)
})

test('問題訊息不複述檔案內容', () => {
  const r = run(`v${V}`, { ...good(), packageJson: JSON.stringify({ version: '0.2.36', secret: 'SEKRET-XYZ' }) }, offMain)
  assert.ok(!r.problems.join('\n').includes('SEKRET'))
})

// ---- 發版閘（#2834 ③）：父提交在主線上的整套檢查 ----
const PARENT = 'a'.repeat(40)
let seq = 0
const mk = (workflowName, status = 'completed', conclusion = 'success', createdAt = '2026-12-07T01:00:00Z') => ({ databaseId: ++seq, workflowName, status, conclusion, createdAt, attempt: 1 })
const runsOf = (...over) => {
  const all = [mk('ASN Node 測試'), mk('ASN 後端測試')]
  return [...all.filter(r => !over.some(o => o.workflowName === r.workflowName && o.replace)), ...over.filter(o => !o.drop).map(({ replace, drop, ...r }) => r)]
}
const gate = (runs, { tag = `v${V}`, prefix, parent = PARENT, gh } = {}) => checkTag({
  tag, files: good(), prefix, git: { isAncestorOfMain: () => true, parentOfTag: () => { if (parent instanceof Error) throw parent; return parent } },
  gh: gh ?? (() => JSON.stringify(runs)),
})
const asked = []
const LOOKUP = '查不到檢查結果，已擋下；重跑 guard 即可'

test('發版閘：全成功放行；查詢參數是父提交、push 事件、100 筆', () => {
  assert.deepEqual(gate(runsOf()), { ok: true, version: V, problems: [] })
  gate(null, { gh: a => { asked.push(a); return '[]' } })
  assert.deepEqual(asked[0], ['run', 'list', '--repo', 'Yooliang/asn', '--commit', PARENT, '--event', 'push', '--limit', '100', '--json', 'databaseId,workflowName,status,conclusion,createdAt,attempt'])
})

test('發版閘：必須成功的兩支（沒有 run 也擋）', () => {
  fails(gate(runsOf({ ...mk('ASN Node 測試', 'completed', 'failure'), replace: true })), /ASN Node 測試.*失敗.*重跑/)
  fails(gate(runsOf({ ...mk('ASN 後端測試', 'in_progress', null), replace: true })), /ASN 後端測試.*還在跑.*等它跑完變綠/)
  fails(gate(runsOf({ ...mk('ASN 後端測試', 'queued', null), replace: true })), /ASN 後端測試.*還在跑/)
  fails(gate(runsOf({ workflowName: 'ASN Node 測試', replace: true, drop: true })), /ASN Node 測試.*沒有跑過/)
  fails(gate([]), /沒有跑過/)
  fails(gate(runsOf({ ...mk('ASN Node 測試', 'completed', 'cancelled'), replace: true })), /ASN Node 測試.*失敗/)
})

test('發版閘：Linux 建置、site-deploy 沒有 run 放行；有 run 就必須成功', () => {
  assert.deepEqual(gate(runsOf()).problems, [])
  assert.deepEqual(gate(runsOf(mk('ASN Linux 建置'), mk('site-deploy'))).problems, [])
  fails(gate(runsOf(mk('ASN Linux 建置', 'completed', 'failure'))), /ASN Linux 建置.*失敗/)
  fails(gate(runsOf(mk('site-deploy', 'in_progress', null))), /site-deploy.*還在跑/)
})

test('發版閘：同一支多筆只看最新一筆（先紅後重跑綠放行、先綠後重跑紅擋、順序無關）', () => {
  const red = mk('ASN Node 測試', 'completed', 'failure', '2026-12-07T01:00:00Z')
  const green = mk('ASN Node 測試', 'completed', 'success', '2026-12-07T02:00:00Z')
  for (const order of [[red, green], [green, red]]) assert.deepEqual(gate([...order, mk('ASN 後端測試')]).problems, [])
  const green0 = mk('ASN Node 測試', 'completed', 'success', '2026-12-07T01:00:00Z')
  const red2 = mk('ASN Node 測試', 'completed', 'failure', '2026-12-07T02:00:00Z')
  for (const order of [[green0, red2], [red2, green0]]) fails(gate([...order, mk('ASN 後端測試')]), /ASN Node 測試.*失敗/)
  // 最新一筆還在跑：擋，不因較舊的綠而放行
  fails(gate([green0, mk('ASN Node 測試', 'in_progress', null, '2026-12-07T03:00:00Z'), mk('ASN 後端測試')]), /ASN Node 測試.*還在跑/)
  // 時間相同：databaseId 較大者為準
  const a = { ...mk('ASN Node 測試', 'completed', 'failure'), databaseId: 10 }
  const b = { ...mk('ASN Node 測試', 'completed', 'success'), databaseId: 11 }
  assert.deepEqual(gate([a, b, mk('ASN 後端測試')]).problems, [])
  fails(gate([{ ...a, databaseId: 12 }, b, mk('ASN 後端測試')]), /ASN Node 測試.*失敗/)
})

test('發版閘：gh 出錯、輸出不是 JSON、不是陣列：一律擋，訊息只有固定那句，不吐原始內文', () => {
  for (const gh of [() => { throw new Error('SEKRET-TOKEN-XYZ HTTP 401') }, () => 'not json SEKRET', () => '', () => '{"a":1}', () => 'null']) {
    const r = gate(null, { gh })
    assert.equal(r.ok, false)
    assert.deepEqual(r.problems, [LOOKUP])
  }
})

test('發版閘：找不到父提交（拋錯、空字串、不是 40 碼）擋下，且不去查 gh', () => {
  for (const parent of [new Error('no'), '', 'abc123', 'g'.repeat(40), 'A'.repeat(40), null, 12345]) {
    let called = false
    const r = gate(null, { parent, gh: () => { called = true; return '[]' } })
    assert.equal(r.ok, false)
    assert.ok(r.problems.some(p => /找不到標籤提交的父提交/.test(p)), String(parent))
    assert.equal(called, false)
  }
})

test('發版閘：三種前綴共用同一個閘', () => {
  for (const [tag, prefix] of [[`v${V}`, 'v'], [`android-v${V}`, 'android-v'], [`linux-v${V}`, 'linux-v']]) {
    assert.deepEqual(gate(runsOf(), { tag, prefix }).problems, [], tag)
    fails(gate(runsOf({ ...mk('ASN Node 測試', 'completed', 'failure'), replace: true }), { tag, prefix }), /ASN Node 測試.*失敗/)
  }
})

test('發版閘：沒有任何環境變數或參數可以略過；原始碼沒有略過開關字樣', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../release/tag_check.mjs'), 'utf8')
  assert.ok(!/SKIP_|BYPASS_|--skip|--force|--no-?gate/i.test(src), '原始碼不能有略過開關型的字樣（SKIP_、BYPASS_、--skip、--force、--no-gate）')
  const failing = runsOf({ ...mk('ASN Node 測試', 'completed', 'failure'), replace: true })
  const env = { ASN_SKIP_CI_GATE: '1', ASN_SKIP_GATE: 'true', SKIP_TAG_CHECK: '1', ASN_RELEASE_AUTO: 'true', CI: 'true' }
  const c = cliEnv(good())
  c.io.gh = () => JSON.stringify(failing)
  assert.equal(main([`v${V}`, '--skip-gate', '--force'], { ...c.env, ...env }, c.io), 1)
  assert.deepEqual(c.written, [])
  assert.ok(c.logs.some(l => /ASN Node 測試/.test(l)))
})

// 白名單比找字樣可靠（字樣抓不到 ASN_FORCE、skipGate、--ignore-ci、ASN_RELEASE_OVERRIDE 這類新寫法）：
// tag_check 的 main() 只准讀三個環境變數、命令列旗標只有 --prefix；任何新讀的 env 或新旗標都要紅。
const ENV_ALLOWED = ['GITHUB_OUTPUT', 'GITHUB_REF_NAME', 'GITHUB_REPOSITORY']
const FLAGS_ALLOWED = ['--prefix', '--is-ancestor'] // --is-ancestor 是 main() 裡呼叫 git merge-base 的固定參數，不是 CLI 旗標
test('發版閘：main() 只讀 GITHUB_REF_NAME／GITHUB_REPOSITORY／GITHUB_OUTPUT 三個環境變數、旗標只有 --prefix（白名單）', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../release/tag_check.mjs'), 'utf8')
  // 靜態：原始碼裡所有 env.X／env['X']／process.env.X 的名字、所有 '--旗標' 字面值
  const envNames = [...new Set([...src.matchAll(/\benv(?:\.|\[\s*['"`])([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1]))].sort()
  // 旗標：掃整個 main() 本體的所有 '--字面值'（含換行、先放進變數再比對的寫法）；gh 子命令的 --commit、--event 等寫在 main 之外，不在範圍
  const mainBody = src.slice(src.indexOf('export function main('), src.indexOf('\nif (isMainScript('))
  assert.ok(mainBody.length > 200, '抓不到 main() 本體')
  const flags = [...new Set([...mainBody.matchAll(/['"`](--[A-Za-z][\w-]*)/g)].map(m => m[1]))].sort()
  assert.ok(envNames.length >= 2 && flags.length >= 1, '白名單規則抓不到東西，可能已失效')
  assert.deepEqual(envNames.filter(n => !ENV_ALLOWED.includes(n)), [], '讀了白名單以外的環境變數')
  assert.deepEqual(flags.filter(f => !FLAGS_ALLOWED.includes(f)), [], '多了白名單以外的命令列旗標')
  // 動態：真的跑 main()，記下它碰過的 env 名字（含走 Proxy 的存取）
  const c = cliEnv(good())
  const seen = new Set()
  const env = new Proxy({ ...c.env, GITHUB_REF_NAME: `v${V}`, GITHUB_OUTPUT: '/dev/null' }, { get: (t, k) => { if (typeof k === 'string') seen.add(k); return t[k] }, has: (t, k) => { seen.add(String(k)); return k in t }, ownKeys: t => { seen.add('*ownKeys*'); return Reflect.ownKeys(t) } })
  main([], env, c.io)
  assert.deepEqual([...seen].filter(k => !ENV_ALLOWED.includes(k)), [], '執行時讀了白名單以外的環境變數')
})

test('發版閘：CLI 的 repo 取 GITHUB_REPOSITORY（沒有就用預設），gh 出錯回 1', () => {
  const c = cliEnv(good())
  const seen = []
  c.io.gh = a => { seen.push(a[3]); return JSON.stringify(runsOf()) }
  assert.equal(main([`v${V}`], { ...c.env, GITHUB_REPOSITORY: 'Org/repo' }, c.io), 0)
  assert.equal(main([`v${V}`], c.env, c.io), 0)
  assert.deepEqual(seen, ['Org/repo', 'Yooliang/asn'])
  const d = cliEnv(good())
  d.io.gh = () => { throw new Error('boom') }
  assert.equal(main([`v${V}`], d.env, d.io), 1)
  assert.ok(d.logs.includes(`- ${LOOKUP}`))
})

// ---- CLI ----
const cliEnv = (files, { ancestor = true, out = [] } = {}) => {
  const logs = []
  const written = []
  const env = { GITHUB_OUTPUT: 'out.txt' }
  const io = {
    readFile: p => {
      const n = p.replace(/\\/g, '/')
      if (n.endsWith('package.json')) return files.packageJson
      if (n.endsWith('Cargo.lock')) return files.cargoLock
      if (n.endsWith('Cargo.toml')) return files.cargoToml
      if (n.endsWith('tauri.conf.json')) return files.tauriConf
      if (n.endsWith('plugin.json')) return files.pluginJson
      if (n.endsWith('CHANGELOG.md')) return files.changelog
      throw new Error('ENOENT')
    },
    appendFile: (p, t) => written.push([p, t]),
    run: a => { out.push(a); if (!ancestor) throw new Error('not ancestor') },
    log: s => logs.push(s),
    gh: () => JSON.stringify(runsOf()),
    parentOf: () => PARENT,
  }
  return { env, io, logs, written, out }
}

test('CLI：通過寫 GITHUB_OUTPUT 的 version，呼叫 git merge-base --is-ancestor <標籤>^{commit} origin/main', () => {
  const c = cliEnv(good())
  assert.equal(main([`v${V}`], c.env, c.io), 0)
  assert.deepEqual(c.written, [['out.txt', `version=${V}\n`]])
  assert.deepEqual(c.out, [['merge-base', '--is-ancestor', `v${V}^{commit}`, 'origin/main']])
})

test('CLI：不在 main 或版本不符回 1 且不寫輸出；檔案讀不到也失敗', () => {
  const a = cliEnv(good(), { ancestor: false })
  assert.equal(main([`v${V}`], a.env, a.io), 1)
  assert.deepEqual(a.written, [])
  const b = cliEnv({ ...good(), cargoLock: lock('0.2.36') })
  assert.equal(main([`v${V}`], b.env, b.io), 1)
  const c = cliEnv({})
  assert.equal(main([`v${V}`], c.env, c.io), 1)
})

test('真實檔案：目前 repo 的版本檔彼此一致，用自己的版本當標籤能通過版本與 CHANGELOG 檢查', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const rd = rel => fs.readFileSync(path.join(root, rel), 'utf8')
  const files = { packageJson: rd('package.json'), cargoLock: rd('src-tauri/Cargo.lock'), cargoToml: rd('src-tauri/Cargo.toml'), tauriConf: rd('src-tauri/tauri.conf.json'), pluginJson: fs.readFileSync(path.join(root, '../plugins/claude-mod/.claude-plugin/plugin.json'), 'utf8'), changelog: rd('CHANGELOG.md') }
  const v = JSON.parse(files.packageJson).version
  const r = checkTag({ tag: `v${v}`, files, git: onMain })
  assert.deepEqual(r.problems, [])
})

// ---- 前綴（#1944：手機版 android-v<版本>，電腦版 v<版本>；兩邊互不吃對方的標籤）----
test('前綴 android-v：android-v0.2.37 通過且版本去掉前綴；預設仍是 v', () => {
  assert.deepEqual(checkTag({ tag: `android-v${V}`, files: good(), git: onMain, prefix: 'android-v' }), { ok: true, version: V, problems: [] })
  assert.deepEqual(checkTag({ tag: `v${V}`, files: good(), git: onMain }).problems, [])
})

test('前綴：v 標籤不能過 android-v 檢查、android-v 標籤不能過預設 v 檢查（含 v0.2.37-android）；壞格式與未知前綴失敗', () => {
  for (const [tag, prefix] of [[`v${V}`, 'android-v'], [`android-v${V}`, 'v'], [`v${V}-android`, 'android-v'], [`v${V}-android`, 'v'], ['android-v0.2', 'android-v'], [`android-v${V}.1`, 'android-v'], [`Android-v${V}`, 'android-v'], [`android-v${V}-rc1`, 'android-v'], [`android${V}`, 'android-v']]) {
    const r = checkTag({ tag, files: good(), git: onMain, prefix })
    assert.equal(r.ok, false, `${tag} / ${prefix}`)
    assert.match(r.problems[0], /標籤格式/)
  }
  const bad = checkTag({ tag: `x${V}`, files: good(), git: onMain, prefix: 'x' })
  assert.equal(bad.ok, false); assert.match(bad.problems[0], /不認得的標籤前綴/)
})

test('前綴 android-v：版本檔不一致仍失敗（四處都跟去掉前綴後的版本比）、不在 main 仍失敗', () => {
  fails(checkTag({ tag: `android-v${V}`, files: { ...good(), packageJson: JSON.stringify({ version: '0.2.36' }) }, git: onMain, prefix: 'android-v' }), /package\.json.*0\.2\.36/)
  fails(checkTag({ tag: `android-v${V}`, files: good(), git: offMain, prefix: 'android-v' }), /origin\/main/)
  fails(checkTag({ tag: `android-v${V}`, files: { ...good(), changelog: changelog('0.2.36') }, git: onMain, prefix: 'android-v' }), /CHANGELOG/)
})

test('CLI：--prefix android-v 吃 android-v 標籤、寫 version（不含前綴）；v 標籤被擋；不帶 --prefix 時 android-v 標籤被擋（asn-release.yml 的呼叫不變）', () => {
  const a = cliEnv(good())
  assert.equal(main([`android-v${V}`, '--prefix', 'android-v'], a.env, a.io), 0)
  assert.deepEqual(a.written, [['out.txt', `version=${V}\n`]])
  assert.deepEqual(a.out, [['merge-base', '--is-ancestor', `android-v${V}^{commit}`, 'origin/main']])
  const b = cliEnv(good())
  assert.equal(main([`v${V}`, '--prefix', 'android-v'], b.env, b.io), 1)
  assert.deepEqual(b.written, [])
  const c = cliEnv(good())
  assert.equal(main([`android-v${V}`], c.env, c.io), 1)
  const d = cliEnv(good())
  assert.equal(main([`v${V}`], d.env, d.io), 0)
})

// ---- 前綴 linux-v（Linux 版 linux-v<版本>）：三條線互不吃對方的標籤 ----
test('前綴 linux-v：linux-v0.2.37 通過且版本去掉前綴；v／android-v 標籤不能過，linux-v 標籤也不能過其他前綴', () => {
  assert.deepEqual(checkTag({ tag: `linux-v${V}`, files: good(), git: onMain, prefix: 'linux-v' }), { ok: true, version: V, problems: [] })
  for (const [tag, prefix] of [[`v${V}`, 'linux-v'], [`android-v${V}`, 'linux-v'], [`linux-v${V}`, 'v'], [`linux-v${V}`, 'android-v'], [`linux-v${V}-rc1`, 'linux-v'], [`linux-v${V}.1`, 'linux-v'], [`Linux-v${V}`, 'linux-v'], ['linux-v0.2', 'linux-v']]) {
    const r = checkTag({ tag, files: good(), git: onMain, prefix })
    assert.equal(r.ok, false, `${tag} / ${prefix}`)
    assert.match(r.problems[0], /標籤格式/)
  }
})

test('CLI：--prefix linux-v 查的是 linux-v 標籤本身在不在 main（不是 v<版本>）；版本檔不一致仍失敗', () => {
  const a = cliEnv(good())
  assert.equal(main([`linux-v${V}`, '--prefix', 'linux-v'], a.env, a.io), 0)
  assert.deepEqual(a.written, [['out.txt', `version=${V}\n`]])
  assert.deepEqual(a.out, [['merge-base', '--is-ancestor', `linux-v${V}^{commit}`, 'origin/main']])
  const b = cliEnv(good(), { ancestor: false })
  assert.equal(main([`linux-v${V}`, '--prefix', 'linux-v'], b.env, b.io), 1)
  const c = cliEnv({ ...good(), cargoLock: lock('0.2.36') })
  assert.equal(main([`linux-v${V}`, '--prefix', 'linux-v'], c.env, c.io), 1)
})

// #2834 ③ 接線：三支發版流程的 guard job 要查得到主線檢查——tag_check 那步 env 有 GH_TOKEN、job 有 permissions actions: read、checkout 有 fetch-depth: 0。
// 標籤推出之後這三支不能再改，所以接線錯了只能升版重發；這裡逐支守住（含手機版）。
const WIRED = ['asn-release.yml', 'asn-release-linux.yml', 'asn-release-android.yml'].map(f => `.github/workflows/${f}`)
const wfRaw = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
function guardWiringProblems(raw, label) {
  const { wf, error } = loadWorkflow(raw, label)
  if (error) return [`${label}：${error}`]
  const job = wf.jobs.guard
  const steps = stepsOf(job)
  const tagStep = steps.find(s => typeof s.run === 'string' && /node release\/tag_check\.mjs/.test(s.run))
  const out = []
  if (permsOf(job)?.actions !== 'read') out.push(`${label}：guard 沒有 permissions 的 actions: read`)
  if (!tagStep) out.push(`${label}：guard 找不到跑 tag_check 的步驟`)
  else if (tagStep.env?.GH_TOKEN !== '${{ github.token }}') out.push(`${label}：tag_check 那步 env 沒有 GH_TOKEN: \${{ github.token }}`)
  if (!steps.some(s => /^actions\/checkout@/.test(String(s.uses ?? '')) && String(s.with?.['fetch-depth']) === '0')) out.push(`${label}：guard 的 checkout 沒有 fetch-depth: 0`)
  return out
}
test('發版閘接線：三支發版流程的 guard 都有 GH_TOKEN、actions: read、fetch-depth: 0；拿掉任一項都要紅', () => {
  for (const f of WIRED) assert.deepEqual(guardWiringProblems(wfRaw(f), f), [], f)
  const bad = [
    [/GH_TOKEN/, 'GH_TOKEN: ${{ github.token }}\n          TAG:', 'TAG:'],
    [/actions: read/, '      actions: read\n', ''],
    [/fetch-depth/, 'fetch-depth: 0', 'fetch-depth: 1'],
  ]
  for (const f of WIRED) for (const [re, from, to] of bad) {
    const raw = wfRaw(f)
    assert.ok(raw.includes(from), `${f}：找不到要改的文字 ${from.trim()}`)
    assert.ok(guardWiringProblems(raw.replace(from, to), f).some(p => re.test(p)), `${f}：拿掉 ${from.trim()} 沒有變紅`)
  }
})

const TAGGED = 'b'.repeat(40)
const lineGate = (byCommit, { commit = TAGGED, gh } = {}) => checkTag({
  tag: `v${V}`, files: good(),
  git: { isAncestorOfMain: () => true, parentOfTag: () => PARENT, commitOfTag: () => { if (commit instanceof Error) throw commit; return commit }, lineOf: () => ({ problems: [], start: PARENT }) },
  gh: gh ?? (args => JSON.stringify(byCommit[args[args.indexOf('--commit') + 1]] ?? [])),
})
const lineRuns = (...over) => runsOf(mk('ASN Linux 建置'), ...over)

test('發版線標籤：標籤指到的提交自己的檢查（Node、後端、Linux 建置）全綠才放行，查詢不限推送事件', () => {
  const ok = { [PARENT]: lineRuns(), [TAGGED]: lineRuns() }
  assert.deepEqual(lineGate(ok), { ok: true, version: V, problems: [] })
  const asked2 = []
  lineGate(ok, { gh: a => { asked2.push(a); return JSON.stringify(lineRuns()) } })
  assert.deepEqual(asked2.at(-1), ['run', 'list', '--repo', 'Yooliang/asn', '--commit', TAGGED, '--limit', '100', '--json', 'databaseId,workflowName,status,conclusion,createdAt,attempt'])
})

test('發版線標籤：標籤提交上的檢查紅了、還在跑、沒跑過，都不放行，講明是哪一支', () => {
  const withTagged = tagged => ({ [PARENT]: lineRuns(), [TAGGED]: tagged })
  fails(lineGate(withTagged(runsOf({ ...mk('ASN Node 測試', 'completed', 'failure'), replace: true }, mk('ASN Linux 建置')))), /發版線提交的檢查「ASN Node 測試」失敗了/)
  fails(lineGate(withTagged(lineRuns({ ...mk('ASN 後端測試', 'in_progress', null), replace: true }))), /發版線提交的檢查「ASN 後端測試」還在跑/)
  fails(lineGate(withTagged(runsOf())), /發版線提交的檢查「ASN Linux 建置」在標籤指到的提交上沒有跑過/)
  fails(lineGate(withTagged([])), /沒有跑過/)
})

test('發版線標籤：人改過更新說明後的新提交要看新提交的檢查，不沿用舊提交的綠', () => {
  const NEW = 'c'.repeat(40)
  const checks = { [PARENT]: lineRuns(), [TAGGED]: lineRuns(), [NEW]: runsOf(mk('ASN Linux 建置', 'queued', null)) }
  assert.deepEqual(lineGate(checks).problems, [])
  fails(lineGate(checks, { commit: NEW }), /ASN Linux 建置」還在跑/)
})

test('發版線標籤：查不到標籤提交或查詢失敗，擋下而不是放行；一般主線標籤不多查一次', () => {
  const ok = { [PARENT]: lineRuns(), [TAGGED]: lineRuns() }
  fails(lineGate(ok, { commit: new Error('no tag') }), /找不到標籤指到的提交/)
  fails(lineGate(ok, { gh: a => { if (a.includes(TAGGED)) throw new Error('boom'); return JSON.stringify(lineRuns()) } }), /查不到檢查結果/)
  const calls = []
  gate(runsOf(), { gh: a => { calls.push(a); return JSON.stringify(runsOf()) } })
  assert.equal(calls.length, 1)
})
