import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const OLD = /\b(aero-btn|m-btn|gs-btn)\b/

test('#2105 終端三檔：不再有舊按鈕 class，並自己引入共用按鈕', () => {
  for (const f of ['lib/term/term-remote-input.mjs', 'lib/term/term-remote.mjs', 'lib/term/term-view.mjs']) {
    const s = read(f)
    assert.ok(!OLD.test(s), `${f} 還有舊按鈕 class`)
    assert.match(s, /<asn-button\b/, `${f} 沒用共用按鈕`)
    assert.match(s, /components: \{[^}]*AsnButton/, `${f} 沒自己登記共用按鈕`)
    assert.match(s, /import \{[^}]*AsnButton[^}]*\} from '[./]+\/core\/ui-kit\.mjs'/, `${f} 沒引入共用按鈕`)
  }
})

test('#2105 終端三檔：貼上取消在左、送出是主要級在右；回到最新保留定位 class；重試與再開一次照舊觸發', () => {
  const i = read('lib/term/term-remote-input.mjs')
  assert.ok(i.indexOf('level="primary" @click="pasteYes"') > 0)
  assert.ok(i.indexOf('@click="pasteNo"') < i.indexOf('@click="pasteYes"'))
  assert.match(i, /<asn-button @click="back">/)
  assert.match(read('lib/term/term-remote.mjs'), /<asn-button v-if="barInline \|\| !expired" @click="again">/)
  const v = read('lib/term/term-view.mjs')
  assert.match(v, /<asn-button class="term-view-latest" v-if="behind" @click="jumpLatest">/)
  assert.match(v, /<asn-button level="primary" @click="confirmPaste">/)
  assert.match(v, /<asn-button @click="cancelPaste">/)
  assert.ok(v.indexOf('@click="cancelPaste"') < v.indexOf('@click="confirmPaste"'))
  assert.match(v, /<asn-button @click="retry">重試<\/asn-button>/)
})
