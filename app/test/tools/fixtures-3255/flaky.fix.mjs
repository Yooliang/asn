import test from 'node:test'
import { bump } from './count.mjs'

if (bump('flaky') === 1) throw new Error('Unable to deserialize cloned data due to invalid or unsupported version.')
test('甲', () => {})
