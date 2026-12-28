export const PROJECT = 'asnmessenger';
export const REGION = 'asia-east1';
export const DATABASE = 'https://asnmessenger-default-rtdb.asia-southeast1.firebasedatabase.app';
export const SECRET = 'asn-console-github-app';

export const TICK_ACCOUNT = `console-tick@${PROJECT}.iam.gserviceaccount.com`;
export const SETUP_ACCOUNT = `console-setup@${PROJECT}.iam.gserviceaccount.com`;


export const BOARD = 'console';
export const AT = {
  board: 'collector/control/board',
  pack: 'collector/control/pack',
  writer: 'collector/control/writer',
  releaser: 'collector/control/releaser',
  localHand: 'collector/hand/local',
  cloudHand: 'collector/hand/cloud',
  app: 'collector/app',
  setup: 'collector/setup',
  lock: 'collector/lock',
  memo: 'collector/memo',
  merged: 'collector/merged',
  packState: 'collector/pack',
};


const HOST = `https://${REGION}-${PROJECT}.cloudfunctions.net`;
export const SETUP_URL = `${HOST}/consoleAppSetup`;
export const CALLBACK_URL = `${HOST}/consoleAppCallback`;
export const SETUP_LIMIT_S = 300;

export const PERMISSIONS = {
  contents: 'write',
  pull_requests: 'write',
  checks: 'read',
  actions: 'read',
  statuses: 'read',
  issues: 'read',
  metadata: 'read',
};

export const MANIFEST = {
  name: 'ASN Console Yooliang',
  description: 'ASN 主控台：看檢查進度，把簽好的 PR 一起合進主線',
  url: 'https://asn-console.web.app',
  redirect_url: CALLBACK_URL,
  public: false,
  default_permissions: PERMISSIONS,
};
