import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const wfDir = new URL('../../../.github/workflows/', import.meta.url)
const STEP = '- name: 建置 deb 與 AppImage'

function packSteps() {
  const out = []
  for (const f of fs.readdirSync(wfDir).filter(n => /\.ya?ml$/.test(n))) {
    const lines = fs.readFileSync(new URL(f, wfDir), 'utf8').split(/\r?\n/)
    lines.forEach((line, i) => {
      if (line.trim() !== STEP) return
      const indent = line.length - line.trimStart().length
      const body = []
      for (let k = i + 1; k < lines.length; k++) {
        const l = lines[k]
        if (l.trim() && l.length - l.trimStart().length <= indent) break
        body.push(l)
      }
      out.push({ file: f, text: body.join('\n') })
    })
  }
  return out
}

test('#8073 打 AppImage 的每一處都帶 --verbose：linuxdeploy 失敗時記錄寫得出原因，不會只剩「failed to run linuxdeploy」', () => {
  const steps = packSteps()
  assert.deepEqual(steps.map(s => s.file).sort(), ['asn-linux-build.yml', 'asn-release-linux.yml'], '打包那一步改名或多一份，這支要跟著看')
  for (const { file, text } of steps) {
    assert.match(text, /-- npm run build -- --verbose\s*$/m, `${file}：打包要帶 --verbose`)
  }
})
