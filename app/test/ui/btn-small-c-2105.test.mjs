import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = f => fs.readFileSync(path.join(ui, f), 'utf8')
const OLD = /\b(aero-btn|m-btn|gs-btn)\b/

test('#2105 電腦小檔 C：連接工具與切換模型框不再有舊按鈕 class，並自己引入共用按鈕', () => {
  for (const f of ['lib/launch/connect-tools.mjs', 'lib/launch/model-picker.mjs']) {
    const s = read(f)
    assert.ok(!OLD.test(s), `${f} 還有舊按鈕 class`)
    assert.match(s, /<asn-button\b/, `${f} 沒用共用按鈕`)
    assert.match(s, /components: \{[^}]*AsnButton/, `${f} 沒自己登記共用按鈕`)
    assert.match(s, /import \{[^}]*AsnButton[^}]*\} from '[./]+\/core\/ui-kit\.mjs'/, `${f} 沒引入共用按鈕`)
  }
})

test('#2105 電腦小檔 C：完成與確定是主要級，取消與複製指令是次要級，忙碌時不能按', () => {
  const c = read('lib/launch/connect-tools.mjs')
  assert.match(c, /<asn-button level="primary" v-if="!results" :disabled="busy" @click="submit">/)
  assert.match(c, /<asn-button level="primary" v-else @click="enter">/)
  assert.match(c, /<asn-button v-if="piDetected" @click\.prevent="login">/)
  const a = read('lib/launch/model-picker.mjs')
  assert.match(a, /<asn-button v-if="run\.manual" @click="copy">/)
  assert.match(a, /<asn-button :disabled="run\.busy" @click="\$emit\('close'\)">/)
  assert.match(a, /<asn-button level="primary" v-if="choices && !run\.done && !run\.error" :disabled="run\.busy \|\| same \|\| Boolean\(wrong\) \|\| found\.state !== 'ready'" @click="submit">/)
})
