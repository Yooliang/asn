import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const rule = (selector) => css.split('\n').filter((l) => l.startsWith(`${selector} {`)).join('\n');

test('發版的版號那一列：名稱疊在數字上面，手機寬度不撐寬整頁', () => {
  assert.match(rule('.release .totals'), /grid-template-columns: repeat\(3, auto\)/);
  assert.match(rule('.release .totals p'), /display: block/);
  assert.match(rule('.release .totals span'), /display: block/);
  assert.match(rule('.release .totals b'), /font-size: clamp\(24px, 8vw, 30px\)/);
});
