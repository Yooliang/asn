// #2769：名字當鍵守門的 R2 不掃 workflow 守門測試檔（它們比的是 job 名與 GitHub 事件名）；只排 R2、只排這類檔。
// 測試字串用拼的：這支檔自己不在排除樣式內，不能讓守門掃到字面上的比對。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scanSources } from '../helpers/name-key-scan.mjs'
import { R2_NON_PARTNER_FILES, isR2NonPartnerFile } from '../helpers/name-key-r2.mjs'

const FAKE = { migrationCutoff: '20990101000000', rust: { files: [] }, js: { files: [], functions: [] }, sql: { functions: [] } }
const hitsOf = (file, text) => scanSources([{ file, text }], FAKE).hits
const r2 = (file, text) => hitsOf(file, text).filter(h => h.rule === 'R2').length

const EVENT = ['github.event_', 'name'].join('') + " == 'push'"
const JOB = ['name', '!==', 'only'].join(' ')
const JOB_RS = ['name', '!=', 'only'].join(' ')
const PERSON = ['agent', 'name'].join('.') + ' ' + '='.repeat(3) + ' target'
const WF_FILES = ['app/test/tools/release-workflow-guard.test.mjs', 'app/test/logic/site-deploy-workflow-guard.test.mjs', 'app/test/ui/new-workflow-guard.test.mjs', 'app/test/rust/release-rehearsal-guard.test.mjs']

test('#2769 R2：workflow 守門測試檔裡的事件名與 job 名比對不算', () => {
  assert.ok(R2_NON_PARTNER_FILES.length > 0, '排除名單不能是空的')
  for (const file of WF_FILES) {
    assert.ok(isR2NonPartnerFile(file), file)
    for (const line of [`if (${EVENT}) f()`, `if (${JOB}) f()`, `if (${PERSON}) f()`]) assert.equal(r2(file, `const k = 1\n${line}\n`), 0, `${file}：${line}`)
  }
})

test('#2769 R2：同樣的字串放在一般路徑照抓；名字不是 workflow 守門的檔照抓', () => {
  for (const file of ['app/ui/x.mjs', 'app/test/ui/other.test.mjs', 'app/test/rust/other-guard.test.mjs', 'app/test/tools/workflow-helper.mjs']) {
    assert.ok(!isR2NonPartnerFile(file), file)
    for (const line of [`if (${EVENT}) f()`, `if (${JOB}) f()`, `if (${PERSON}) f()`]) assert.equal(r2(file, `${line}\n`), 1, `${file}：${line}`)
  }
  assert.equal(r2('app/src-tauri/src/x.rs', `fn a() { if ${JOB_RS} {} }`), 1)
})

test('#2769 R2：只排 R2，其他規則在排除的檔裡照掃', () => {
  const file = 'app/test/tools/release-workflow-guard.test.mjs'
  const text = 'const r = find_by_' + 'name(a)\n'
  assert.deepEqual(hitsOf(file, text).map(h => h.rule), ['R3'])
})
