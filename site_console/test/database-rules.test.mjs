import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { rules } = JSON.parse(readFileSync(new URL('../database.rules.json', import.meta.url), 'utf8'));

const walk = (node, path = []) => Object.entries(node).flatMap(([k, v]) => (k.startsWith('.') ? [{ path, rule: k, value: v }] : walk(v, [...path, k])));
const allowed = (kind, at) => {
  let node = rules;
  for (const part of ['', ...at.split('/').filter(Boolean)]) {
    node = part ? node?.[part] ?? Object.entries(node ?? {}).find(([k]) => k.startsWith('$'))?.[1] : node;
    if (!node) return false;
    if (node[kind]) return true;
  }
  return false;
};

test('整份規則裡，准的只有一條：讀 console', () => {
  assert.deepEqual(walk(rules).filter((r) => r.value !== false), [{ path: ['console'], rule: '.read', value: true }]);
});

test('開關、狀態、鎖、設定用的指紋：外面讀不到也寫不進去', () => {
  for (const at of ['', 'collector', 'collector/control/board', 'collector/control/pack', 'collector/control/writer', 'collector/hand','collector/hand/local', 'collector/hand/cloud','collector/pack', 'collector/memo', 'collector/merged', 'collector/lock', 'collector/app', 'collector/setup', '別的']) {
    assert.equal(allowed('.read', at), false, `讀得到 ${at}`);
    assert.equal(allowed('.write', at), false, `寫得進 ${at}`);
  }
});

test('看板：讀得到、寫不進去', () => {
  assert.equal(allowed('.read', 'console/prs'), true);
  assert.equal(allowed('.write', 'console/prs'), false);
});

test('發版進度與它的更新時間：讀得到、寫不進去', () => {
  for (const at of ['console/release', 'console/releaseAt']) {
    assert.equal(allowed('.read', at), true, `讀不到 ${at}`);
    assert.equal(allowed('.write', at), false, `寫得進 ${at}`);
  }
});

test('進度與它的標題、更新時間：讀得到、寫不進去', () => {
  for (const at of ['console/progress', 'console/progress/title', 'console/progressAt']) {
    assert.equal(allowed('.read', at), true, `讀不到 ${at}`);
    assert.equal(allowed('.write', at), false, `寫得進 ${at}`);
  }
});
