export const heading = (title) => (title ? `${title} 進度` : '進度');
export const leftLabel = (title) => (title ? `張 ${title} 議題` : '張議題');
export const olderNote = (older) => older.map(({ version, n }) => `${version} 還剩 ${n} 張`).join('、');
export const progressNote = ({ title, stale, at, percent, clock }) => {
  if (stale) return `資料停在 ${clock(at)}`;
  if (!title) return '收集程式較舊';
  return percent;
};
