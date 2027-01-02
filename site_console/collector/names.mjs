
const WORKFLOWS = {
  'ASN 畫面截圖比對': { label: '畫面比對', kind: 'shot' },
  'ASN Linux 建置': { label: '編譯與測試', kind: 'build' },
  'ASN Node 測試': { label: '介面邏輯測試', kind: 'test' },
  'ASN 後端測試': { label: '後端測試', kind: 'back' },
  'ASN PR 範本檢查': { label: '說明範本檢查', kind: 'rule' },
  'ASN 主線失敗通知': { label: '主線失敗通知', kind: 'rule' },
  'ASN 安裝檢查（用已上架的兩版演練）': { label: '安裝檢查', kind: 'test' },
  'ASN Linux 電腦版實跑檢查': { label: '電腦版實跑檢查', kind: 'test' },
  'ASN Linux 安裝檢查（官網那一行指令）': { label: '安裝指令檢查', kind: 'test' },
  'ASN 單的狀態自動換': { label: '單的狀態自動換', kind: 'rule' },
  'ASN 入口請求量每日檢查': { label: '入口請求量檢查', kind: 'rule' },
  'Linux 無畫面 WezTerm 實驗（#893）': { label: '終端機實驗', kind: 'build' },
  'site-deploy': { label: '官網更新', kind: 'site' },
  'console-deploy': { label: '主控台更新', kind: 'site' },
  'demo-deploy': { label: '示範站更新', kind: 'site' },
  'download-deploy': { label: '下載頁更新', kind: 'site' },
  'liff-deploy': { label: 'LINE 入口更新', kind: 'site' },
  'webapp-deploy': { label: '網頁版更新', kind: 'site' },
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
  'node-test-run': ['介面邏輯測試', 'test'],
  'plugin-tests': ['外掛測試', 'test'],
  'console-tests': ['主控台測試', 'test'],
  'edge-functions-run': ['後端功能測試', 'back'],
  'desktop-check': ['電腦版實跑檢查', 'test'],
  'console-dryrun': ['主控台上線前檢查', 'site'],
  'console-deploy': ['主控台上線', 'site'],
  'console-gate': ['主控台上線前檢查（彙總）', 'site'],
  'webapp-dryrun': ['網頁版上線前檢查', 'site'],
  'webapp-deploy': ['網頁版上線', 'site'],
  'webapp-gate': ['網頁版上線前檢查（彙總）', 'site'],
  'liff-dryrun': ['LINE 入口上線前檢查', 'site'],
  'liff-deploy': ['LINE 入口上線', 'site'],
  'liff-gate': ['LINE 入口上線前檢查（彙總）', 'site'],
  'demo-deploy': ['示範站上線', 'site'],
  'download-deploy': ['下載頁上線', 'site'],
  plan: ['判斷要不要更新', 'site'],
  notify: ['通知', 'rule'],
  'install-check': ['安裝檢查', 'test'],
  check: ['入口請求量檢查', 'rule'],
  probe: ['終端機實驗', 'build'],
  merged: ['合併後換狀態', 'rule'],
  'fix-labeled': ['標待修後換狀態', 'rule'],
  closed: ['關單後換狀態', 'rule'],
  'verify-labeled': ['標等驗收後指定驗收人', 'rule'],
  'patrol-due': ['巡檢到期提醒', 'rule'],
  'verify-patrol': ['驗收巡檢', 'rule'],
  'device-remainder': ['真機剩項巡檢', 'rule'],
  'verify-comment': ['驗收留言處理', 'rule'],
  guard: ['發版前守門', 'ship'],
  'preflight-play': ['商店上架前檢查', 'ship'],
  'android-build': ['手機版打包', 'ship'],
  'android-upload': ['手機版上傳商店', 'ship'],
  linux: ['Linux 版打包', 'ship'],
  'linux-bridge': ['Linux 無視窗版打包', 'ship'],
  'linux-smoke': ['Linux 版開畫面試跑', 'test'],
  'linux-smoke-gate': ['Linux 版開畫面試跑（彙總）', 'test'],
  'attest-linux': ['Linux 版來源證明', 'ship'],
  'linux-sign': ['Linux 版簽章', 'ship'],
  'linux-publish': ['Linux 版發佈', 'ship'],
  'linux-site-publish': ['Linux 版上官網', 'ship'],
  'linux-site-record': ['Linux 版發佈紀錄', 'ship'],
  desktop: ['電腦版打包', 'ship'],
  android: ['手機版打包', 'ship'],
  attest: ['來源證明', 'ship'],
  'desktop-sign': ['電腦版簽章', 'ship'],
  'desktop-publish': ['電腦版發佈', 'ship'],
  'site-publish': ['官網發佈', 'ship'],
  'site-draft': ['官網草稿', 'ship'],
  'site-record': ['發佈紀錄', 'ship'],
  'notify-site-record': ['發佈紀錄通知', 'ship'],
  Linux: ['終端機 Linux 版打包', 'build'],
  'Windows（windows-2022）': ['終端機 Windows 版打包', 'build'],
};

const WORKFLOW_JOBS = {
  'site-deploy': { scope: ['判斷官網要不要演練', 'site'] },
  'console-deploy': { scope: ['判斷主控台要不要演練', 'site'] },
  'liff-deploy': { scope: ['判斷 LINE 入口要不要演練', 'site'] },
  'webapp-deploy': { scope: ['判斷網頁版要不要演練', 'site'] },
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
