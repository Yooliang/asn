import { showBoard } from './board.js';

export const PAGES = [
  { id: 'board', name: '開發進度', needs: null, show: showBoard },
];

export const allowed = (pages, me) => pages.filter((p) => p.needs === null || me.actions.includes(p.needs));

export function pick(pages, me, hash, current = null) {
  const menu = allowed(pages, me);
  if (!hash.startsWith('#/')) return { menu, page: current ?? menu[0] ?? null };
  return { menu, page: menu.find((p) => p.id === hash.slice(2)) ?? null };
}
