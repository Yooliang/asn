import test from 'node:test';
import assert from 'node:assert/strict';

crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));
const { default: worker } = await import('../../cloudflare/edge-tts/worker.js');
const { speakableText } = await import('../../app/ui/lib/voice/tts-player.mjs');

const LETTER = /[\p{L}\p{N}]/u;
async function say(text) {
  const spoken = [];
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    const on = {};
    return { status: 101, webSocket: {
      accept() {}, close() {},
      addEventListener: (k, fn) => { on[k] = fn; },
      send(m) {
        const s = /<voice name='([^']+)'>.*?<prosody[^>]*>([\s\S]*)<\/prosody>/.exec(m);
        if (!s) return;
        spoken.push({ voice: s[1], text: s[2] });
        queueMicrotask(() => {
          if (LETTER.test(s[2].replace(/[ー゛゜]/g, ''))) on.message({ data: Uint8Array.from([0, 10, ...Buffer.from('Path:audio'), 1, 2]).buffer });
          on.message({ data: 'Path:turn.end' });
        });
      },
    } };
  };
  try {
    const r = await worker.fetch(new Request('https://x.example/tts', { method: 'POST', headers: { 'x-asn-tts-secret': 's' }, body: JSON.stringify({ text, voice: 'zh-TW-HsiaoChenNeural' }) }), { ASN_TTS_SECRET: 's' });
    return { status: r.status, spoken };
  } finally { globalThis.fetch = real; }
}
const JA = 'ja-JP-NanamiNeural', ZH = 'zh-TW-HsiaoChenNeural';

test('人名的「・」、日期的「〜」不算日文，整句一次念完', async () => {
  for (const text of ['瑪麗・居禮', '3〜5天會到', '・先存檔\n・再重開', '等一下〜']) {
    assert.deepEqual(await say(text), { status: 200, spoken: [{ voice: ZH, text }] });
  }
});

test('句中的日文照舊換日文聲音，長音照念', async () => {
  const { status, spoken } = await say('他說スーパー很近');
  assert.equal(status, 200);
  assert.deepEqual(spoken, [{ voice: ZH, text: '他說' }, { voice: JA, text: 'スーパー' }, { voice: ZH, text: '很近' }]);
});

test('整段日文念得出來，不再說文字太長', async () => {
  const ja = '私は学生です。今日は東京へ行って、友達と一緒にお寿司を食べました。とても美味しかったです。';
  assert.deepEqual(await say(ja), { status: 200, spoken: [{ voice: JA, text: ja }] });
  const mixed = `這句日文是這個意思：\n${ja}\n翻成中文就好。`;
  const got = await say(mixed);
  assert.equal(got.status, 200);
  assert.deepEqual(got.spoken.map((s) => s.voice), [ZH, JA, ZH]);
  const list = Array.from({ length: 20 }, (_, i) => `第${i}個字\nあ`).join('\n');
  assert.equal((await say(list)).status, 200);
});

test('#8003 按喇叭時換行已經換成逗號或空格：日文前後的中文照舊用選的聲音', async () => {
  const ja = '私は学生です。今日は東京へ行って、友達と一緒にお寿司を食べました。とても美味しかったです。';
  for (const [raw, want] of [
    [`這句日文是這個意思：\n${ja}\n翻成中文就好。`, [[ZH, '這句日文是這個意思：'], [JA, ja], [ZH, '翻成中文就好。']]],
    [`日文原文\n${ja}`, [[ZH, '日文原文，'], [JA, ja]]],
    [`這句日文是什麼意思：${ja}`, [[ZH, '這句日文是什麼意思：'], [JA, ja]]],
  ]) {
    const got = await say(speakableText(raw));
    assert.equal(got.status, 200);
    assert.deepEqual(got.spoken.map((s) => [s.voice, s.text]), want, raw);
  }
});

test('#8003 分得太碎時退回照句子分，還是念得完', async () => {
  const list = Array.from({ length: 40 }, (_, i) => `第${i}項，これはテストです`).join('，');
  assert.equal((await say(speakableText(list))).status, 200);
});

test('只有標點念不出來時照舊回失敗，太長照舊擋', async () => {
  assert.equal((await say('・・・')).status, 502);
  assert.equal((await say('長'.repeat(2001))).status, 413);
});
