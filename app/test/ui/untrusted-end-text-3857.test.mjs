import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { OP_LABEL } from '../../ui/lib/partner/partner-ops.mjs'

test('#3857 沒授權那一句裡的按鈕名稱和夥伴操作表的名稱同一份（改名時這裡會紅）', () => {
  const rs = fs.readFileSync(fileURLToPath(new URL('../../src-tauri/src/view/view_remote.rs', import.meta.url)), 'utf8')
  const line = rs.split('\n').find(l => l.includes('"input_untrusted" =>'))
  assert.ok(line, '要有沒授權那一句')
  assert.ok(line.includes(`「${OP_LABEL.close}」`) && line.includes(`「${OP_LABEL.resume}」`), line)
  assert.ok(!line.includes(OP_LABEL.restart), '不叫人按沒有的「重開」')
})
