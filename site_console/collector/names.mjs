
const WORKFLOWS = {
  'ASN 畫面截圖比對': { label: '畫面比對', kind: 'shot' },
  'ASN Linux 建置': { label: '編譯與測試', kind: 'build' },
  'ASN Node 測試': { label: '介面邏輯測試', kind: 'test' },
  'ASN 後端測試': { label: '後端測試', kind: 'back' },
  'ASN PR 範本檢查': { label: '說明範本檢查', kind: 'rule' },
  'ASN 主線失敗通知': { label: '主線失敗通知', kind: 'rule' },
  'site-deploy': { label: '官網更新', kind: 'site' },
  'WezTerm 自建（20240203 正式版＋上游': { label: '終端機自建', kind: 'build' },
};

const JOBS = {
  scope: ['判斷要跑哪些', 'build'],
  'sql-tests': ['資料規則測試', 'test'],
  'bridge-check': ['無視窗版編譯', 'build'],
  'headless-test': ['無視窗版測試', 'test'],
  'android-check': ['手機版編譯', 'build'],
  'android-kotlin': ['Android 測試', 'test'],
  'windows-check': ['Windows 版檢查', 'build'],
  'windows-real': ['Windows 版實機測試', 'test'],
  'smoke-ui': ['開畫面試跑', 'test'],
  'smoke-ui-gate': ['開畫面試跑（彙總）', 'test'],
  'linux-build-gate': ['編譯與測試（彙總）', 'build'],
  'rust-check': ['核心程式編譯', 'build'],
  'rust-test': ['核心程式測試', 'test'],
  build: ['打包安裝檔', 'build'],
  'node-test': ['介面邏輯測試', 'test'],
  'edge-functions': ['後端功能測試', 'back'],
  'cloud-skill-doc': ['雲端代理說明檢查', 'rule'],
  'owner-names-guard': ['稱呼用字檢查', 'rule'],
  'relay-cloud-agent': ['雲端代理連線測試', 'back'],
  'relay-machine': ['設備連線測試', 'back'],
  'pr-checklist': ['說明範本檢查', 'rule'],
  'ui-shots': ['電腦畫面比對', 'shot'],
  判斷是否動到畫面: ['判斷有沒有動到畫面', 'shot'],
  設定項目效果紀錄: ['設定效果比對', 'shot'],
  '設定項目效果紀錄（合併比對）': ['設定效果比對（彙總）', 'shot'],
  'site-dryrun': ['官網上線前檢查', 'site'],
  'site-deploy': ['官網上線', 'site'],
  'site-gate': ['官網上線前檢查（彙總）', 'site'],
  'wezterm-gate': ['終端機自建（彙總）', 'build'],
  alert: ['主線失敗通知', 'rule'],
};

const WORKFLOW_JOBS = {
  'site-deploy': { scope: ['判斷官網要不要演練', 'site'] },
};

const SHIP = /發版/;

export function workflowInfo(workflow) {
  const known = WORKFLOWS[workflow];
  if (known) return known;
  if (SHIP.test(workflow)) return { label: '發版', kind: 'ship' };
  return { label: workflow || '其他檢查', kind: 'test' };
}

const SHORT_MAX = 300;
export const short = (text) => text.slice(0, SHORT_MAX);

export function splitShard(name) {
  const clean = short(name).replace(/\s*\(?\$\{\{.*$/, '').trim();
  const m = clean.match(/^(.*?)\s*\(?(\d+(?:\/\d+)?)\)?$/);
  return m ? { base: m[1].trim(), shard: m[2] } : { base: clean, shard: '' };
}

export function jobInfo(workflow, name) {
  const { base, shard } = splitShard(name);
  const flow = workflowInfo(workflow);
  const hit = WORKFLOW_JOBS[workflow]?.[base] ?? JOBS[base];
  const label = hit ? hit[0] : base;
  const kind = flow.kind === 'ship' ? 'ship' : hit ? hit[1] : flow.kind;
  return { label: shard ? `${label} ${shard}` : label, kind };
}
