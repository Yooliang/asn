// 「沒開放遠端管理」要說清楚是哪個原因、去哪裡改（#1611）：電腦端把原因句放在名單回報的 launch_closed_reason，前端照原因句或短句顯示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readModule } from '../helpers/rs-module.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLOSED_REASONS, REASON, closedWhy, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { WHY_MAX, briefWhy } from '../../ui/lib/partner/partner-menu.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const asnRoot = path.join(here, '../..')

const friend = { id: 'P/claude', partnerId: 'p_00000000000000000001', node: 'P', agent: 'claude', nick: 'claude', status: 'idle', engine: 'claude', kind: 'claude' }
const ctxOf = extra => ({ machines: machinesByNode({ machines: [{ node: 'P', online: true, launcher: null, ...extra }] }), loaded: true, signedIn: true })
const renameOf = ctx => menuItems(friend, ctx).find(i => i.key === 'rename')

test('三種原因：反灰原因就是那台回報的原因句', () => {
  for (const r of Object.values(CLOSED_REASONS)) {
    assert.equal(closedWhy({ launch_closed_reason: r }), r)
    const it = renameOf(ctxOf({ launch_closed_reason: r }))
    assert.equal(it.ok, false)
    assert.equal(it.reason, r)
  }
})

test('舊電腦（沒帶原因）、空字串、只有空白：維持泛用說法', () => {
  for (const extra of [{}, { launch_closed_reason: null }, { launch_closed_reason: '' }, { launch_closed_reason: '   ' }]) {
    assert.equal(closedWhy(extra), REASON.closed)
    assert.equal(renameOf(ctxOf(extra)).reason, REASON.closed)
  }
  assert.equal(closedWhy(undefined), REASON.closed)
})

test('不認得的原因文字：加上「這台設備不開放開新夥伴：」照它寫的顯示', () => {
  const r = '自己寫的原因'
  assert.equal(closedWhy({ launch_closed_reason: r }), `這台設備不開放開新夥伴：${r}`)
  assert.equal(renameOf(ctxOf({ launch_closed_reason: r })).reason, `這台設備不開放開新夥伴：${r}`)
})

test('開放中（有 launcher）不受影響，就算殘留舊原因也照開放處理', () => {
  const it = renameOf(ctxOf({ launcher: { profiles: [] }, launch_closed_reason: CLOSED_REASONS.noCwd }))
  assert.equal(it.ok, true)
})

test('長句講去哪裡改；短句 20 字內', () => {
  assert.match(CLOSED_REASONS.noConsent, /設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」/)
  assert.match(CLOSED_REASONS.noProfile, /找不到 Claude/)
  assert.match(CLOSED_REASONS.noCwd, /設定 → 安全性，在「可以開新夥伴的資料夾」加上資料夾/)
  const want = { noConsent: '那台沒勾開新夥伴的允許', noProfile: '那台還找不到 Claude', noCwd: '那台白名單是空的' }
  for (const [k, short] of Object.entries(want)) {
    assert.equal(briefWhy(CLOSED_REASONS[k]), short)
    assert.ok([...short].length <= WHY_MAX)
  }
  assert.equal(briefWhy(CLOSED_REASONS.headlessNoConsent), '那台沒開遠端管理', '沒有視窗版的短句（#2863 3c）')
  assert.equal(briefWhy(CLOSED_REASONS.headlessNoCwd), '那台白名單是空的')
  assert.equal(briefWhy(REASON.closed), '這台電腦沒開放遠端管理', '泛用說法的短句照舊')
})

test('跨語言一致：launcher.rs 的原因句常數與前端常數表逐字相同', () => {
  const rs = srcModule('bridge/launcher.rs')
  const grab = name => {
    const m = rs.match(new RegExp(`pub const ${name}: &str = "([^"]*)";`))
    assert.ok(m, `launcher.rs 找不到 ${name}`)
    return m[1]
  }
  assert.equal(grab('CLOSED_NO_CONSENT'), CLOSED_REASONS.noConsent)
  assert.equal(grab('CLOSED_NO_PROFILE'), CLOSED_REASONS.noProfile)
  assert.equal(grab('CLOSED_NO_CWD'), CLOSED_REASONS.noCwd)
  assert.match(rs, /pub const HEADLESS_CLOSED_NO_CONSENT: &str = headless_on_hint!\(\);/)
  assert.equal(srcModule('cell_macros.rs').match(/macro_rules! headless_on_hint \{\s*\(\) => \{\s*"([^"]*)"/)?.[1], CLOSED_REASONS.headlessNoConsent)
  assert.equal(grab('HEADLESS_CLOSED_NO_CWD'), CLOSED_REASONS.headlessNoCwd)
  assert.match(rs, /Some\(NO_CONFIG\) => Some\(CLOSED_NO_CONSENT\)/)
  assert.match(rs, /Some\(NO_REMOTE_PROFILE\) \| Some\(crate::launch::config::ERR_NO_SETUP\) => Some\(CLOSED_NO_PROFILE\)/)
  assert.match(rs, /Some\(NO_CWD\) \| Some\(crate::launch::config::ERR_CWD_ALLOW_EMPTY\) => Some\(CLOSED_NO_CWD\)/)
  // 兩句 loader 的錯誤字要是 config.rs 的常數，且 loader 真的用它們出錯（不是各寫各的字）
})

test('roster 上報：平台與原因兩鍵一起送；launcher 欄仍是摘要或 null（原因不放進去）', () => {
  const assemble = readModule(path.join(asnRoot, 'src-tauri/src/bridge/roster/assemble.rs'))
  const upload = readModule(path.join(asnRoot, 'src-tauri/src/bridge/core/roster_upload.rs'))
  assert.match(assemble, /body\["platform"\] = json!\(m\.platform\)/)
  assert.match(assemble, /body\["launch_closed_reason"\] = json!\(m\.launch_closed_reason\)/)
  assert.match(upload, /meta: Some\(roster::UploadMeta \{ platform: crate::relay::platform_name\(\), launch_closed_reason: closed_reason \}\)/)
  assert.match(upload, /RosterBodyParts \{[^}]*\blauncher,/)
  assert.doesNotMatch(upload, /\blauncher: [^,\n]*closed_reason/)
})

test('「允許」的字樣統一：舊的「允許遠端開視窗與管理視窗」不再出現在程式', () => {
  const OLD = '允許遠端開視窗與管理視窗'
  const roots = [path.join(asnRoot, 'src-tauri', 'src'), path.join(asnRoot, 'ui')]
  const hits = []
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'target' || e.name === '.git') continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(rs|mjs|js|html|css|md|json)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes(OLD)) hits.push(path.relative(asnRoot, p))
    }
  }
  roots.forEach(walk)
  assert.deepEqual(hits, [])
})
