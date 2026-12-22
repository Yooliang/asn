import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanFont } from '../helpers/token-font-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

test('#5657 scanFont 共用出口：字級與間距宣告分流、寫死 px 與 token 使用判定', () => {
  const mixed = scanFont('.a{font-size:16px;padding:8px}')
  assert.deepEqual(mixed.decls, [{ prop: 'font-size', value: '16px' }, { prop: 'padding', value: '8px' }])
  assert.deepEqual(mixed.font.map(d => d.prop), ['font-size'])
  assert.deepEqual(mixed.spacing.map(d => d.prop), ['padding'])
  assert.deepEqual(mixed.px.map(d => d.px), ['16px'])
  assert.deepEqual(mixed.spacingPx.map(d => d.px), ['8px'])
  assert.deepEqual(mixed.exact.map(d => d.px), ['16px'])
  assert.equal(mixed.tokenUses, 0)
  const token = scanFont('.a{font-size:var(--fs-3)}')
  assert.deepEqual(token.px, [])
  assert.equal(token.tokenUses, 1)
  const commented = scanFont('/* .a{font-size:16px} */ .b{font:14px/1.5 sans-serif}')
  assert.deepEqual(commented.decls, [{ prop: 'font', value: '14px/1.5 sans-serif' }])
  assert.deepEqual(commented.exact.map(d => d.px), ['14px'])
  const fallback = scanFont('.a{--fs-3:16px;font-size:var(--x,15px)}')
  assert.deepEqual(fallback.px.map(d => d.px), ['15px'])
  assert.deepEqual(fallback.exact, [])
})

test('#5657 已遷二十三支守門走共用 scanFont、本地定義不再存在', () => {
  const names = ['token-font-about-panel-2105', 'token-font-account-card-2105', 'token-font-aero-2105', 'token-font-ask-box-2105', 'token-font-chat-media-2105', 'token-font-choice-card-2105', 'token-font-group-2105', 'token-font-kit-2105', 'token-font-launch-stage-2105', 'token-font-line-2105', 'token-font-mobile-css-2105', 'token-font-mobile-page-2105', 'token-font-modern-2105', 'token-font-parts-2105', 'token-font-relogin-drawer-2105', 'token-font-shared-look-2105', 'token-font-skin-common-2105', 'token-font-style-base-2105', 'token-font-style-settings-2105', 'token-font-style-shell-2105', 'token-font-update-panel-2105', 'token-font-voice-screen-2105', 'token-inline-shot-2105']
  assert.equal(names.length, 23)
  assert.equal(new Set(names).size, names.length)
  const onDisk = fs.readdirSync(here).filter(file => /^token-font-.+-2105\.test\.mjs$/.test(file)).map(file => file.replace(/\.test\.mjs$/, '')).sort()
  assert.deepEqual(onDisk, names.filter(name => name.startsWith('token-font-')).sort(), '目錄裡每一支 font 守門都要登記在本探針，新增守門沒登記就紅')
  for (const file of fs.readdirSync(here).filter(file => file.endsWith('.test.mjs') && file !== 'token-font-scan-font-shared-5657.test.mjs')) {
    const raw = fs.readFileSync(path.join(here, file), 'utf8')
    const masked = lexJs(raw).masked
    if (raw.includes('token-font-scan-2105') && /(?<![\w$])scanFont(?![\w$])/.test(masked)) {
      assert.ok(names.includes(file.replace(/\.test\.mjs$/, '')), file + ' 有用到共用 scanFont 就要登記在本探針')
    }
  }
  for (const name of names) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = source.split(/\r\n|[\n\r\u2028\u2029]/)
    const importLine = lines.find(line => /^import \{[^}]*\} from '\.\.\/helpers\/token-font-scan-2105\.mjs'$/.test(line) && line.slice(line.indexOf('{') + 1, line.indexOf('}')).split(',').map(part => part.trim()).includes('scanFont'))
    assert.ok(importLine, name + ' 要有一行真匯入以裸名從 token-font-scan 匯入 scanFont、不准別名頂替')
    const maskedLines = lexJs(source).masked.split(/\r\n|[\n\r\u2028\u2029]/)
    const skeleton = line => line.replace(/'[^']*'/, match => "'" + ' '.repeat(match.length - 2) + "'")
    assert.ok(maskedLines.some(line => line === skeleton(importLine)), name + ' 的匯入行要是真語句、不能只出現在字串或註解裡')
    const bannedIndex = lines.findIndex(line => line.startsWith('const BANNED_NAMES ='))
    const bannedLine = bannedIndex >= 0 ? lines[bannedIndex] : ''
    const bannedList = bannedLine.slice(bannedLine.indexOf('['), bannedLine.lastIndexOf(']') + 1)
    assert.ok(bannedList.includes("'scanFont'"), name + ' 的 BANNED_NAMES 陣列裡要釘住 scanFont')
    const maskedBanned = maskedLines[bannedIndex] ?? ''
    assert.equal((maskedBanned.match(/'/g) ?? []).length, (bannedLine.match(/'/g) ?? []).length, name + ' 的 BANNED_NAMES 那行引號要全是真字串、不能藏在註解裡')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const { masked, tokens } = lexJs(rest)
    assert.ok(!boundNames(tokens).has('scanFont'), name + ' 不得在匯入行之外綁定 scanFont')
    assert.ok(/(?<![\w$.])scanFont\s*\(/.test(masked), name + ' 要在註解與字串之外以裸名真的呼叫 scanFont')
  }
})
