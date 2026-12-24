const PARTS = ['display', 'board', 'key'];

export async function showBoard(box, { fetchFn, load = () => import('../app.js') }) {
  const res = await fetchFn('../index.html', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`讀不到進度頁 ${res.status}`);
  const page = new DOMParser().parseFromString(await res.text(), 'text/html');
  box.classList.add('is-board');
  box.append(...PARTS.map((id) => document.importNode(page.getElementById(id), true)));
  await load();
}
