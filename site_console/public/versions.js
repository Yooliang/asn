import { ORDER } from './gates.js';

export const NO_VERSION = '沒標版本';

const NUMBER = /^\d+(\.\d+)+$/;
const kindOf = (name) => (NUMBER.test(name) ? 0 : name === NO_VERSION ? 2 : 1);

function inOrder(a, b) {
  const kind = kindOf(a) - kindOf(b);
  if (kind || kindOf(a) !== 0) return kind || a.localeCompare(b, 'zh-Hant');
  return a.localeCompare(b, 'en', { numeric: true });
}

const nameOf = (p) => p.version || NO_VERSION;

function split(prs, older = []) {
  if (prs.every((p) => p.version === undefined) && !older.length) return prs.length ? [['', prs]] : [];
  return [...new Set([...prs, ...older].map(nameOf))].sort(inOrder).map((name) => [name, prs.filter((p) => nameOf(p) === name)]);
}

const countOf = (older) => older.reduce((sum, { n }) => sum + n, 0);
const missing = (n) => (n ? [`另有 ${n} 張比較舊的沒列`] : []);

function noteOf(list, older) {
  const drafts = list.filter((p) => p.draft).length;
  return { live: `${list.length - drafts} 張正式`, drafts, old: missing(countOf(older)) };
}

export function prList(prs, older = []) {
  const rank = (p) => ORDER.indexOf(p.stage);
  const sorted = [...prs].sort((a, b) => a.draft - b.draft || rank(a) - rank(b) || b.n - a.n);
  const all = noteOf(sorted, older);
  return {
    note: [all.live, `${all.drafts} 張草稿`, ...all.old].join('，'),
    groups: split(sorted, older).map(([name, list]) => {
      const { live, drafts, old } = noteOf(list, older.filter((o) => nameOf(o) === name));
      const ready = list.filter((p) => p.stage === 'ready').length;
      return { name, prs: list, note: [live, ...(drafts ? [`${drafts} 張草稿`] : []), `可以合併 ${ready} 張`, ...old].join('，') };
    }),
  };
}

export const perVersion = (prs, test) => split(prs).map(([name, list]) => ({ name, n: list.filter(test).length })).filter(({ n }) => n > 0);
