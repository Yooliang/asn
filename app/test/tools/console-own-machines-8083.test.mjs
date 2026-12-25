import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mayUseOwn } from '../../../site_console/collector/own.mjs'
import { PACK_COND } from '../helpers/pack-runs-on.mjs'

const onOwn = new Function('github', 'startsWith', `return ${PACK_COND}`)
const REPO = 'Yooliang/asn'

const asWorkflow = ({ event, head_branch: branch, from }) => onOwn({
  event_name: event,
  head_ref: event === 'pull_request' ? branch : '',
  ref: `refs/heads/${branch}`,
  repository: REPO,
  event: { pull_request: { head: { repo: { full_name: from } } } },
}, (text, head) => text.startsWith(head))

test('#8083 主控台去問哪些檢查跑在自己的機器上，條件跟檢查流程的 runs-on 一致', () => {
  const answers = ['pull_request', 'push', 'workflow_dispatch', 'schedule'].flatMap(event => ['main', 'pack/a', 'fix/a', 'v0.4.1'].flatMap(branch => (event === 'pull_request' ? [REPO, 'other/asn'] : [REPO]).map(from => {
    const run = { event, head_branch: branch, from }
    assert.equal(mayUseOwn(run), asWorkflow(run), `${event} ${branch} ${from}`)
    return mayUseOwn(run)
  })))
  assert.equal(answers.filter(Boolean).length, 2)
})
