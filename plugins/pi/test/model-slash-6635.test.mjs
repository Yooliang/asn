import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { MODEL_RE, PROVIDER_RE, nextRequests, parseRequest, pickModel } from '../control.mjs'
import { EXT_VERSION } from '../inbox.mjs'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'

const vectors = name => JSON.parse(fs.readFileSync(new URL(`../../../shared/test-vectors/${name}.json`, import.meta.url), 'utf8'))
const SPEC = vectors('pi-model-spec'), IDS = vectors('model-id')
const rust = fs.readFileSync(new URL('../../../app/src-tauri/src/bridge/engines/pi_control.rs', import.meta.url), 'utf8')

test('#6635 電腦端寫得出來的請求，擴充都讀得到，提供者和模型沒被拆錯', () => {
  const root = tmpDir('pi-control-slash-'), dir = path.join(root, 's1')
  fs.mkdirSync(dir, { recursive: true })
  SPEC.accept.forEach((a, i) => {
    const rec = { v: 1, id: `r${i}`, op: 'set_model', model: a.model, at: i, ...(a.provider ? { provider: a.provider } : {}) }
    fs.writeFileSync(path.join(dir, `r${i}.json`), JSON.stringify(rec))
    assert.deepEqual(parseRequest(path.join(dir, `r${i}.json`), `r${i}`), { id: `r${i}`, op: 'set_model', model: a.model, provider: a.provider || null, at: i }, a.spec)
  })
  assert.equal(nextRequests(root, 's1', new Set(), 99).length, SPEC.accept.length)
})

test('#6635 型號照統一規則，只少中括號；空段、. 與 .. 都不收', () => {
  for (const id of IDS.valid) assert.equal(MODEL_RE.test(id), !/[[\]]/.test(id), id)
  for (const id of IDS.invalid) assert.equal(MODEL_RE.test(id), false, JSON.stringify(id))
  for (const bad of ['', 'a/b', '..', '-x', 'a'.repeat(51)]) assert.equal(PROVIDER_RE.test(bad), false, bad)
})

test('#6635 同名模型在 OpenRouter 和原廠都有：照請求的提供者挑，不挑錯', () => {
  const viaRouter = { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' }, direct = { provider: 'anthropic', id: 'claude-sonnet-5' }
  const list = { available: [direct, viaRouter], all: [direct, viaRouter] }
  assert.equal(pickModel(list, 'openrouter', 'anthropic/claude-sonnet-5').model, viaRouter)
  assert.equal(pickModel(list, 'anthropic', 'claude-sonnet-5').model, direct)
})

test('#6635 電腦端用來認新擴充的版本號，跟擴充報的一樣', () => {
  assert.equal(Number(/pub const MODEL_ID_EXT: u64 = (\d+);/.exec(rust)[1]) <= EXT_VERSION, true)
  assert.equal(Number(/pub const SELF_OPS_EXT: u64 = (\d+);/.exec(rust)[1]), EXT_VERSION, '叫停、壓縮和擴充報的版本對得上')
})
