import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GUIDES } from '../../ui/lib/settings/guides.mjs'

test('#7863 使用說明：電腦重開後 Claude 和 pi 夥伴都會接回，不再叫人手動喚醒 pi', () => {
  const said = GUIDES.flatMap(g => g.blocks).map(b => b.t ?? '').filter(t => t.includes('自動接回'))
  assert.ok(said.some(t => t.includes('由 ASN 開著的 Claude 和 pi 夥伴')), said.join('\n'))
  assert.ok(!said.some(t => t.includes('用 pi 開的')), said.join('\n'))
})
