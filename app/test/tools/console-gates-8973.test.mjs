import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { settleAggregates } from '../../../site_console/collector/lib.mjs';
import { isMap, loadWorkflow, needsOf } from '../helpers/workflow-model.mjs';

const dir = new URL('../../../.github/workflows/', import.meta.url);
const shownName = (id, job) => job?.name ?? id;

function gates() {
  return readdirSync(dir).filter((f) => f.endsWith('.yml')).sort().flatMap((file) => {
    const { wf, error } = loadWorkflow(readFileSync(new URL(file, dir), 'utf8'), file);
    assert.equal(error, undefined, `${file} 讀不懂：${error}`);
    return Object.entries(wf.jobs)
      .filter(([id, job]) => isMap(job) && id.endsWith('-gate') && /always\(\)/.test(String(job.if ?? '')))
      .map(([id, job]) => ({ file, workflow: wf.doc.name, name: shownName(id, job), parts: needsOf(job).filter((n) => !String(job.if).includes(`needs.${n}.`)).map((n) => shownName(n, wf.jobs[n])) }));
  });
}

test('#8973 流程裡代號 -gate 結尾的彙總項，底下任何一項被取消時都算被取消，不算沒過', () => {
  const all = gates();
  assert.ok(all.length >= 10, `只找到 ${all.length} 個彙總項，讀法可能壞了`);
  const wrong = all.flatMap(({ file, workflow, name, parts }) => parts.filter((cut) => {
    const checks = [...parts.map((part) => ({ workflow, name: part, state: part === cut ? 'cancel' : 'skip' })), { workflow, name, state: 'fail' }];
    return settleAggregates(checks).at(-1).state !== 'cancel';
  }).map((cut) => `${file}：${name} 認不得 ${cut}`));
  assert.deepEqual(wrong, [], '請補進 site_console/collector/lib.mjs 的 WHOLE_WORKFLOW_GATES 或 GATE_PARTS');
});
