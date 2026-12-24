import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
const SHARED_NAMES = ['cssUnescape', 'unescapeCss', 'sharedCssUnescape', 'cssEscapeDecode', 'cssUnescapeStrict']
const INLINE_COPY = String.raw`d.value.replace(/\\([0-9a-fA-F]{1,6}`
const localCopyViolations = source => {
  const { masked, tokens } = lexJs(source)
  const kept = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind === 'name' && token.value === 'import' && tokens[i - 1]?.value !== '.' && !['(', '.'].includes(tokens[i + 1]?.value)) {
      while (i < tokens.length && tokens[i].kind !== 'string') i++
      continue
    }
    kept.push(token)
  }
  const bound = boundNames(kept), violations = SHARED_NAMES.filter(name => bound.has(name)).map(name => 'local definition: ' + name)
  for (const name of SHARED_NAMES) {
    if (new RegExp('(?<![\\w$.])globalThis\\s*\\.\\s*' + name + '\\s*=(?![=>])').test(masked)) violations.push('globalThis assignment: ' + name)
    for (const m of source.matchAll(new RegExp('(?<![\\w$.])globalThis\\s*\\[\\s*([\'"])' + name + '\\1\\s*\\]\\s*=(?![=>])', 'g'))) if (masked.startsWith('globalThis', m.index)) violations.push('globalThis assignment: ' + name)
  }
  for (let at = source.indexOf(INLINE_COPY); at >= 0; at = source.indexOf(INLINE_COPY, at + 1)) if (masked.startsWith('d.value.replace(', at)) violations.push('inline copy: d.value.replace')
  return violations
}
test('#5657 cssUnescape 共用出口：與各守門原 inline 定義逐字等價的解碼行為', () => {
  assert.equal(cssUnescape(String.raw`@\69 mport`), '@import')
  assert.equal(cssUnescape(String.raw`var(--\72 adius-1)`), 'var(--radius-1)')
  assert.equal(cssUnescape(String.raw`\000026`), '&')
  assert.equal(cssUnescape(String.raw`\40import`), '@import')
  assert.equal(cssUnescape(String.raw`\-radius\-1`), '-radius-1')
  assert.equal(cssUnescape(String.raw`corner\-shape`), 'corner-shape')
  assert.equal(cssUnescape('border-radius: var(--radius-1)'), 'border-radius: var(--radius-1)')
  assert.equal(cssUnescape(String.raw`\63 orner-shape:`), 'corner-shape:')
})
test('#5657 已遷二十三支 radius 守門走共用 cssUnescape、不再自帶副本', () => {
  for (const [rel, guardImport] of [['test/ui/token-radius-about-panel-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripCodeComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-account-card-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-aero-2105.test.mjs', "import { boundNames, boundText, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-ask-box-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-chat-media-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-choice-card-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripLineComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-group-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-kit-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripLineComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-launch-stage-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripCodeComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-line-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-mobile-css-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-mobile-page-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-modern-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripCodeComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-parts-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-relogin-drawer-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripLineComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-shared-look-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-site-official-sub-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs, stripJsComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-skin-common-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations, stripCodeComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-style-base-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations, makeIsVendorPrep } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-style-settings-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripCodeComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-style-shell-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations, stripLineComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-update-panel-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-voice-screen-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripCodeComments, makeImportViolations } from '../helpers/js-import-guard-2105.mjs'"]]) {
    const source = read(rel)
    assert.ok(source.includes(guardImport), rel)
    assert.ok(!source.includes('const cssUnescape ='), rel)
    assert.ok(!source.includes(String.raw`d.value.replace(/\\([0-9a-fA-F]{1,6}`), rel)
  }
})
test('#6319 自動掃描全部 token 守門與 helper：沒有自帶 cssUnescape 等共用函式副本', () => {
  const guards = fs.readdirSync(path.join(root, 'test/ui')).filter(name => /^token-.*\.test\.mjs$/.test(name)).map(name => 'test/ui/' + name)
  const helpers = fs.readdirSync(path.join(root, 'test/helpers')).filter(name => name.endsWith('.mjs') && name !== 'js-import-guard-2105.mjs').map(name => 'test/helpers/' + name)
  assert.ok(guards.length >= 100, `只掃到 ${guards.length} 支守門，掃描可能是空的`)
  assert.ok(helpers.length >= 50, `只掃到 ${helpers.length} 支 helper，掃描可能是空的`)
  const violations = [...guards, ...helpers].flatMap(rel => localCopyViolations(read(rel)).map(violation => rel + ': ' + violation))
  assert.deepEqual(violations, [])
})
test('#6319 自己定義副本要紅：五個列名與各種綁定形狀都抓得到', () => {
  for (const name of SHARED_NAMES) assert.deepEqual(localCopyViolations(`const ${name} = text => text`), ['local definition: ' + name], name)
  assert.deepEqual(localCopyViolations('function unescapeCss(text) { return text }'), ['local definition: unescapeCss'])
  assert.deepEqual(localCopyViolations('const run = cssUnescape => cssUnescape'), ['local definition: cssUnescape'])
  assert.deepEqual(localCopyViolations('const { cssUnescape } = helpers'), ['local definition: cssUnescape'])
  assert.deepEqual(localCopyViolations(String.raw`const css\u0055nescape = text => text`), ['local definition: cssUnescape'])
  assert.deepEqual(localCopyViolations('globalThis.cssUnescape = text => text'), ['globalThis assignment: cssUnescape'])
  assert.deepEqual(localCopyViolations("globalThis['unescapeCss'] = text => text"), ['globalThis assignment: unescapeCss'])
  assert.deepEqual(localCopyViolations(String.raw`const value = d.value.replace(/\\([0-9a-fA-F]{1,6}[ \t]?|.)/g, x => x)`), ['inline copy: d.value.replace'])
})
test('#6319 正常 import 共用版與 lookalike 不誤殺', () => {
  assert.deepEqual(localCopyViolations("import { cssUnescape } from '../helpers/js-import-guard-2105.mjs'\ncssUnescape(d.value)"), [])
  assert.deepEqual(localCopyViolations("import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'\nunescapeCss(d.value)"), [])
  assert.deepEqual(localCopyViolations("import {\n  cssUnescape as sharedCssUnescape,\n  cssEscapeDecode,\n  cssUnescapeStrict,\n} from '../helpers/js-import-guard-2105.mjs'\nsharedCssUnescape(d.value)"), [])
  assert.deepEqual(localCopyViolations('const cssUnescaped = css => css\nconst cssUnescapeFoo = text => text\nconst myCssUnescape = text => text'), [])
  assert.deepEqual(localCopyViolations("const table = { cssUnescape: 1, unescapeCss() { return 2 } }\ntable.cssUnescape"), [])
  assert.deepEqual(localCopyViolations("const banned = ['cssUnescape', 'unescapeCss']\nconst note = 'const cssUnescape = text => text'"), [])
  assert.deepEqual(localCopyViolations('const value = decodeRefs(text.replace(/\\\\([0-9a-fA-F]{1,6})[ \\t]?/g, x => x))'), [])
})
