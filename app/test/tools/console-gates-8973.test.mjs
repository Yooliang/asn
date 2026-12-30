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
      .map(([id, job]) => ({ file, workflow: wf.doc.name, name: shownName(id, job), parts: needsOf(job).map((n) => shownName(n, wf.jobs[n])) }));
  });
}

test('#8973 流程裡每個彙總項，底下的工作都被取消時算被取消，不算沒過', () => {
  const all = gates();
  assert.ok(all.length >= 10, `只找到 ${all.length} 個彙總項，讀法可能壞了`);
  const wrong = all.filter(({ workflow, name, parts }) => {
    const checks = [...parts.map((part) => ({ workflow, name: part, state: 'cancel' })), { workflow, name, state: 'fail' }];
    return settleAggregates(checks).at(-1).state !== 'cancel';
  });
  assert.deepEqual(wrong.map((g) => `${g.file}：${g.name}`), [], '這些彙總項合併包認不得，請補進 site_console/collector/lib.mjs 的 WHOLE_WORKFLOW_GATES 或 partsOf');
});
