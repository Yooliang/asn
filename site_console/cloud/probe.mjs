import { askPermission } from '../collector/people.mjs';
import { AT } from './config.mjs';

const reason = ({ status, message }) => {
  if (status === 200) return '問得到，但說他沒有寫入權：設定的帳號不對，或權限被收回了';
  if (status === 403 && /rate limit/i.test(message)) return `GitHub 說問太多次了（403）：${message}`;
  if (status === 403) return `GitHub App 的權限不夠（403）：${message}`;
  return `問不到（${status}）：${message}`;
};

export async function probeAccess({ rest, login, log }) {
  if (typeof login !== 'string' || !login) return log('ERROR', `權限查詢沒有試：${AT.writer} 還沒設一個有寫入權的帳號`);
  const answer = await askPermission(rest, login);
  return answer.ok ? log('INFO', `權限查詢正常：問得到 ${login} 有寫入權`) : log('ERROR', `權限查詢不對，拿 ${login} 試：${reason(answer)}`);
}
