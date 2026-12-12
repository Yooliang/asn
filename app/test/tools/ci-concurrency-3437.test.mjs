import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8').replace(/\r\n/g, '\n')

const PER_PR = ['asn-linux-build', 'asn-backend-tests', 'asn-node-tests', 'wezterm-build', 'asn-wezterm-linux-probe']
const RELEASES = ['asn-release', 'asn-release-linux', 'asn-release-android']

test('#3437 同一張 PR 推新提交，舊提交的檢查自動取消；推 main 的每一輪都跑完', () => {
  for (const n of PER_PR) {
    const src = read(`.github/workflows/${n}.yml`)
    const top = src.split(/^jobs:/m)[0]
    const m = /^concurrency:\n  group: (.+)\n  cancel-in-progress: (.+)\n/m.exec(top)
    assert.ok(m, `${n}：頂層沒有 concurrency`)
    assert.match(m[1], /github\.event\.pull_request\.number \|\| github\.sha/, `${n}：群組要以 PR 編號分、推 main 以提交分（main 的各輪才不會互相取消）`)
    assert.match(m[1], /github\.workflow/, `${n}：群組要含 workflow 名稱，不同 workflow 才不會互相取消`)
    assert.match(m[2].trim(), /^\$\{\{ github\.event_name ={2} 'pull_request' \}\}$/, `${n}：只有 pull_request 事件才取消舊的`)
  }
})

test('#3437 發版的 workflow 一律不取消進行中的那輪', () => {
  for (const n of RELEASES) {
    const src = read(`.github/workflows/${n}.yml`)
    assert.match(src, /^concurrency:\n  group: .+\n  cancel-in-progress: false\n/m, `${n}：發版不可被取消`)
  }
})
