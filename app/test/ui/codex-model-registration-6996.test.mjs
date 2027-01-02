import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadVendors } from '../helpers/vendor-contract.mjs'

const items = loadVendors().vendors.codex.routes.local.items

test('#6996 Codex 切換模型與思考強度登記寫已進主線，剩真機項指 #4647', () => {
  for (const id of ['switch-model', 'effort']) {
    assert.equal(items[id].status, 'ready', id)
    assert.match(items[id].why, /已進主線/, id)
    assert.match(items[id].why, /入口先關著等真機試/, id)
    assert.doesNotMatch(items[id].why, /分支/, id)
    assert.deepEqual(items[id].issues, [4647], id)
  }
})
