import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'; import { jsSource } from '../helpers/js-module.mjs'
import {
  COMPOSE_HINT_FULL,
  COMPOSE_HINT_MERGED,
  composeHintTitle,
  composePlaceholder,
} from '../../ui/lib/chat/compose.mjs'

test('輸入提示：整合模式用較短 placeholder，完整說明放在 title', () => {
  assert.equal(composePlaceholder('merged'), COMPOSE_HINT_MERGED)
  assert.equal(composePlaceholder('split'), COMPOSE_HINT_FULL)
  assert.equal(composeHintTitle('split'), '')
  assert.equal(composeHintTitle('merged'), COMPOSE_HINT_FULL)
  assert.ok(COMPOSE_HINT_MERGED.length < COMPOSE_HINT_FULL.length)
})

test('守門：ChatPane 接上 compose 提示與 win-mode；輸入列大頭貼條件與 main 相同', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.ok(pane.includes('composePlaceholder(props.winMode)'))
  assert.ok(pane.includes(':placeholder="composeHint"'))
  assert.ok(pane.includes('v-if="sideCol"'))
  assert.ok(pane.includes('class="dp-fold-bar"'))
  assert.ok(pane.includes('dp-side-stack'))
})
