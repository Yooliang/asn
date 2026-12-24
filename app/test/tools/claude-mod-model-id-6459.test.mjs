import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isModelId } from '../../../plugins/claude-mod/hooks/modelid.ts'

const vectors = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/model-id.json', import.meta.url), 'utf8'))

test('#6459 外掛的模型代號規則跟共用向量逐筆相同', () => {
  assert.ok(vectors.valid.length > 0 && vectors.invalid.length > 0)
  for (const id of vectors.valid) assert.equal(isModelId(id), true, `要收：${JSON.stringify(id)}`)
  for (const id of vectors.invalid) assert.equal(isModelId(id), false, `要擋：${JSON.stringify(id)}`)
  assert.equal(isModelId(undefined), false)
})
