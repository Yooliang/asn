import assert from 'node:assert/strict'
import { jsSource } from './js-module.mjs'

export function lift(file, from, to, deps) {
  const src = jsSource(file)
  const at = src.indexOf(from)
  assert.ok(at > 0, from)
  const named = from.match(/const (\w+)/)?.[1]
  return new Function(...Object.keys(deps), `${src.slice(at, src.indexOf(to, at) + to.length)}; ${named ? `return ${named}` : ''}`)(...Object.values(deps))
}
