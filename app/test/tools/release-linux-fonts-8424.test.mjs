import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf, textOf } from '../helpers/workflow-model.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const FILE = '.github/workflows/asn-release-linux.yml'

function fontProblems(src) {
  const steps = stepsOf(loadWorkflow(src, FILE).wf.jobs['linux-smoke']).map(textOf)
  const font = steps.findIndex(t => /apt-install\.sh[^\n]*fonts-droid-fallback/.test(t) && /\[ -n "\$\(fc-list :lang=zh\)" \] \|\| \{[^\n]*exit 1/.test(t))
  const smoke = steps.findIndex(t => t.includes('node test/smoke/smoke-ui.mjs'))
  if (font < 0) return ['linux-smoke 工作沒有安裝並檢查中文字型']
  return font < smoke ? [] : ['中文字型要在冒煙之前裝']
}

test('#8424 Linux 發版跑冒煙前先裝中文字型，裝完沒有就紅', () => {
  const src = read(FILE)
  assert.deepEqual(fontProblems(src), [])
  assert.match(fontProblems(src.replace('no-install-recommends fonts-droid-fallback', 'no-install-recommends fonts-dejavu-core'))[0], /沒有安裝/)
  assert.match(fontProblems(src.replace('裝完仍然沒有中文字型" >&2; exit 1', '裝完仍然沒有中文字型" >&2; true'))[0], /沒有安裝/)
  const late = src.replace('      - name: 安裝中文字型', '      - name: 冒煙（太早）\n        run: node test/smoke/smoke-ui.mjs\n\n      - name: 安裝中文字型')
  assert.match(fontProblems(late)[0], /之前/)
})
