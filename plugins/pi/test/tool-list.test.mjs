import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as nodeModule from 'node:module'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')

test('#2040 pi 登記的工具一個都不少，每個都叫得動', () => {
  const tools = []
  extension({ on: () => {}, registerTool: t => tools.push(t) })
  assert.deepEqual(tools.map(t => t.name).sort(), ['asn_send', 'asn_set_note', 'asn_status', 'asn_who'])
  for (const t of tools) assert.ok(t.description && typeof t.execute === 'function', t.name)
})
