import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cssUnescape } from '../helpers/js-import-guard-2105.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), read = rel => fs.readFileSync(path.join(root, rel), 'utf8')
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
  for (const [rel, guardImport] of [['test/ui/token-radius-about-panel-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-account-card-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-aero-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-ask-box-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-chat-media-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-choice-card-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-group-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-kit-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-launch-stage-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-line-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-mobile-css-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-mobile-page-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-modern-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-parts-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-relogin-drawer-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-shared-look-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-site-official-sub-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-skin-common-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-style-base-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-style-settings-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-style-shell-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-update-panel-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-radius-voice-screen-2105.test.mjs', "import { boundNames, cssUnescape, lexJs, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'"]]) {
    const source = read(rel)
    assert.ok(source.includes(guardImport), rel)
    assert.ok(!source.includes('const cssUnescape ='), rel)
    assert.ok(!source.includes(String.raw`d.value.replace(/\\([0-9a-fA-F]{1,6}`), rel)
  }
})
test('#5657 已遷十四支 font 守門走共用 cssUnescape、不再自帶 unescapeCss 副本（modern 本地不等價版保留）', () => {
  for (const [rel, guardImport] of [['test/ui/token-font-account-card-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-aero-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-chat-media-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-launch-stage-2105.test.mjs', "import { boundNames, cssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-line-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-mobile-css-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-modern-2105.test.mjs', "import { boundNames, cssUnescape as sharedCssUnescape, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-parts-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-relogin-drawer-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-skin-common-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-style-settings-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-style-shell-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-update-panel-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"], ['test/ui/token-font-voice-screen-2105.test.mjs', "import { boundNames, cssUnescape as unescapeCss, lexJs } from '../helpers/js-import-guard-2105.mjs'"]]) {
    const source = read(rel)
    assert.ok(source.includes(guardImport), rel)
    assert.ok(!source.includes('const unescapeCss ='), rel)
    assert.ok(!source.includes(String.raw`d.value.replace(/\\([0-9a-fA-F]{1,6}`), rel)
  }
})
test('#5657 token-font-page helper fontVarRefs 走共用 cssUnescape、不再自帶 inline 副本', () => {
  const source = read('test/helpers/token-font-page-2105.mjs')
  assert.ok(source.includes("import { cssUnescape } from './js-import-guard-2105.mjs'"))
  assert.ok(source.includes('cssUnescape(d.value)'))
  assert.ok(!source.includes('const cssUnescape ='))
  assert.ok(!source.includes(String.raw`d.value.replace(/\\([0-9a-fA-F]{1,6}`))
})
