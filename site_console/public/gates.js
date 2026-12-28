export const GATES = {
  failed: ['stop', '要修'],
  rejected: ['hold', '要改'],
  conflict: ['hold', '撞主線'],
  running: ['wait', '檢查中'],
  queued: ['wait', '排隊中'],
  cancelled: ['hold', '要重跑'],
  empty: ['wait', '未開始'],
  review: ['wait', '等審查'],
  stacked: ['wait', '等底單'],
  draftReady: ['draft', '等轉正式'],
  ready: ['go', '可以合併'],
};

export const ORDER = ['ready', 'failed', 'rejected', 'conflict', 'cancelled', 'review', 'running', 'queued', 'empty', 'stacked', 'draftReady'];

export function gateOf({ stage, under }) {
  const [state, word] = GATES[stage] ?? ['wait', ''];
  return { state, word, under: stage === 'stacked' ? `#${under}` : '' };
}
