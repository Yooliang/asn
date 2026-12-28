import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { jobInfo, workflowInfo } from '../../../site_console/collector/names.mjs';

const dir = new URL('../../../.github/workflows/', import.meta.url);
const hasChinese = (text) => /[一-鿿]/.test(text);

function flows() {
  return readdirSync(dir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml')).sort().map((file) => {
    const lines = readFileSync(new URL(file, dir), 'utf8').replace(/\r\n/g, '\n').split('\n');
    const name = lines.find((l) => /^name:/.test(l))?.replace(/^name:\s*/, '').replace(/^['"]|['"]$/g, '');
    const jobs = [];
    let inJobs = false;
    for (const line of lines) {
      if (/^jobs:\s*$/.test(line)) inJobs = true;
      else if (inJobs && /^  [A-Za-z0-9_-]+:\s*$/.test(line)) jobs.push({ id: line.trim().slice(0, -1), name: '' });
      else if (inJobs && jobs.length && /^    name:/.test(line) && !jobs.at(-1).name) {
        jobs.at(-1).name = line.replace(/^    name:\s*/, '').replace(/^['"]|['"]$/g, '');
      }
    }
    return { file, name, jobs };
  });
}

test('#8085 每支流程與每個工作都有白話名稱，看板不出現英文代號', () => {
  const missing = [];
  for (const flow of flows()) {
    assert.ok(flow.name, `${flow.file} 沒有流程名稱`);
    assert.ok(flow.jobs.length, `${flow.file} 沒有讀到工作`);
    if (!hasChinese(workflowInfo(flow.name).label)) missing.push(`${flow.file} 流程 ${flow.name}`);
    for (const job of flow.jobs) {
      const shown = job.name || job.id;
      if (!hasChinese(jobInfo(flow.name, shown).label)) missing.push(`${flow.file} 工作 ${shown}`);
    }
  }
  assert.deepEqual(missing, [], `這些還沒有白話名稱，請補進 site_console/collector/names.mjs：\n${missing.join('\n')}`);
});

test('#8085 單上點名的英文代號都換成白話', () => {
  const named = [
    ['ASN Node 測試', 'node-test-run'],
    ['ASN Node 測試', 'console-tests'],
    ['ASN Node 測試', 'plugin-tests'],
    ['ASN 後端測試', 'edge-functions-run'],
    ['ASN Linux 電腦版實跑檢查', 'desktop-check'],
    ['console-deploy', 'console-dryrun'],
    ['console-deploy', 'console-gate'],
    ['console-deploy', 'console-deploy'],
    ['webapp-deploy', 'webapp-dryrun'],
    ['webapp-deploy', 'webapp-gate'],
    ['webapp-deploy', 'webapp-deploy'],
    ['ASN 單的狀態自動換', 'verify-patrol'],
  ];
  for (const [flow, job] of named) {
    const label = jobInfo(flow, job).label;
    assert.ok(hasChinese(label) && label !== job, `${flow} / ${job} 還是 ${label}`);
  }
});

test('#8085 這支守門在每次都跑的測試路徑，只改流程檔的 PR 也跑得到', () => {
  const wf = readFileSync(new URL('asn-node-tests.yml', dir), 'utf8').replace(/\r\n/g, '\n');
  const start = wf.indexOf('\n  node-test-run:\n');
  assert.ok(start >= 0, 'asn-node-tests.yml 找不到 node-test-run 工作');
  const rest = wf.slice(start + 1);
  const next = rest.search(/\n  [A-Za-z0-9_-]+:\s*\n/);
  const job = next >= 0 ? rest.slice(0, next) : rest;
  assert.ok(job.includes('run: npm test'), 'node-test-run 沒有跑 app 的 npm test，這支守門就不會被跑到');
  assert.ok(!/^    if:/m.test(job), 'node-test-run 被加了條件，只改流程檔的 PR 可能略過這支守門');
});
