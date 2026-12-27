import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alarmText } from '../public/alarm.js';

const at = Date.UTC(2026, 11, 24, 6, 0);
const shortUntil = at + 30 * 60_000;

test('#6945 看板頂端：額度不足講得出什麼時候恢復、哪些先不更新；過了時間就不講', () => {
  assert.equal(alarmText({ stale: false, at, lost: false, shortUntil, now: at }), 'GitHub 額度不足，14:30 恢復；這段時間只顧合併，機器和排隊先不更新');
  assert.equal(alarmText({ stale: false, at, lost: false, shortUntil, now: shortUntil }), '');
  assert.equal(alarmText({ stale: false, at, lost: false, shortUntil: 0, now: at }), '');
});

test('#6945 資料停住：是額度不足就講額度，不說工作機沒開；原本的兩句不變', () => {
  assert.equal(alarmText({ stale: true, at, lost: false, shortUntil, now: at }), '資料停在 14:00，GitHub 額度不足，14:30 恢復');
  assert.equal(alarmText({ stale: true, at, lost: false, shortUntil: 0, now: at }), '資料停在 14:00，工作機可能沒開');
  assert.equal(alarmText({ stale: false, at, lost: true, shortUntil: 0, now: at }), '跟主控台的連線斷了，正在重新連接');
});

test('#6945 頁面頂端的字走這一份，讀的是看板資料裡的 quota', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /alarmText\(\{[^}]*shortUntil: data\.shortUntil/);
  assert.match(app, /raw\.quota\?\.shortUntil/);
});
