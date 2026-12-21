import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('頁面與腳本原文沒有寫死的版號', () => {
  for (const file of ['index.html', 'app.js', 'progress-title.js']) {
    const text = readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /\d+\.\d+\s*(進度|議題|里程碑)|(進度|議題|里程碑)\s*\d+\.\d+/, `${file} 有寫死版號`);
  }
  assert.match(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /raw\.progress\.title/);
});
