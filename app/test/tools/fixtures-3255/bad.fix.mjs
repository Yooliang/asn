import test from 'node:test'
import assert from 'node:assert/strict'
import { bump } from './count.mjs'

bump('bad')
test('丙', () => {
  assert.equal(1, 2)
})
