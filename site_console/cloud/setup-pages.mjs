import { createHash } from 'node:crypto';

const STYLE = 'body{font:17px/1.7 system-ui,sans-serif;max-width:32rem;margin:15vh auto 0;padding:0 1.5rem;color:#1c2430;background:#fff}h1{font-size:1.5rem}a,button{display:inline-block;font:inherit;padding:.7rem 1.4rem;border:0;border-radius:.5rem;background:#1c5fd4;color:#fff;text-decoration:none;cursor:pointer}a.text{padding:0;background:none;color:#1c5fd4;text-decoration:underline}@media(prefers-color-scheme:dark){body{color:#e6eaf0;background:#12161c}a.text{color:#8ab4ff}}';
const STYLE_HASH = `'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`;
const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ESCAPE[c]);

function page(status, title, body, { nonce, script = '', form = "'none'" } = {}) {
  const policy = ["default-src 'none'", `style-src ${STYLE_HASH}`, ...(nonce ? [`script-src 'nonce-${nonce}'`] : []), `form-action ${form}`, "base-uri 'none'", "frame-ancestors 'none'"];
  return {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': policy.join('; '),
    },
    html: `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body><h1>${esc(title)}</h1>${body}${script && `<script nonce="${nonce}">${script}</script>`}</body></html>`,
  };
}

export const failPage = (status, title, text) => page(status, title, `<p>${esc(text)}</p>`);

const FILL_CODE = `const f=document.forms[0],c=location.hash.slice(1);if(c){f.code.value=c}else{f.hidden=true;document.getElementById('t').textContent='這個連結不完整，請整段複製再打開一次。'}`;
export const openPage = (nonce) =>
  page(200, '設定自動合併', '<p id="t">按下面的按鈕前往 GitHub，再按一下綠色的建立按鈕。這個連結只能用一次。</p><form method="post"><input type="hidden" name="code"><button>前往 GitHub</button></form>', { nonce, script: FILL_CODE, form: "'self'" });

export const retryPage = ({ owner, code, action }) =>
  page(
    502,
    '沒有設定成功',
    `<p>請先到 <a class="text" href="https://github.com/organizations/${owner}/settings/apps">GitHub 的 App 清單</a>，把剛才建立的那一個刪掉，再按下面的按鈕重來。</p><form method="post" action="${action}"><input type="hidden" name="code" value="${esc(code)}"><button>再試一次</button></form>`,
    { form: "'self'" },
  );

export const goPage = ({ owner, state, manifest, nonce }) =>
  page(
    200,
    '正在前往 GitHub',
    `<p>到 GitHub 之後按一下綠色的建立按鈕就好，名稱不用改。</p><form method="post" action="https://github.com/organizations/${owner}/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}"><button>前往 GitHub</button></form>`,
    { nonce, script: 'document.forms[0].submit()', form: 'https://github.com' },
  );

export const installPage = ({ slug, repo }) =>
  page(200, '建好了，還差一步', `<p>按下面的按鈕安裝。請選「Only select repositories」，只勾 <strong>${esc(repo)}</strong>，再按 Install。</p><p><a href="https://github.com/apps/${esc(slug)}/installations/new">前往安裝</a></p>`);
