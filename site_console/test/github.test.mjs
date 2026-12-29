import test from 'node:test';
import assert from 'node:assert/strict';
import { createGithub } from '../collector/github.mjs';
import { createMeter } from '../collector/queries.mjs';

const reply = (status, body = '') => `HTTP/2.0 ${status}\r\nContent-Type: application/json\r\nX-Y: z\r\n\r\n${body}`;

test('GitHub 寫入：成功給狀態與內容，204 沒有內容；衝突交回 409，不當成連不上', async () => {
  const seen = [];
  const answers = [async () => reply('201 Created', '{"sha":"abc"}'), async () => reply('204 No Content'), async () => Promise.reject(new Error('gh api -i：gh: Merge conflict (HTTP 409)'))];
  const meter = createMeter();
  const github = createGithub({
    meter,
    exec: (file, args, options) => {
      seen.push([file, args, options.input]);
      return answers[seen.length - 1]();
    },
  });
  assert.deepEqual(await github.rest('POST', 'repos/x/y/merges', { head: '甲' }), { status: 201, data: { sha: 'abc' } });
  assert.deepEqual(seen[0], ['gh', ['api', '-i', '-X', 'POST', 'repos/x/y/merges', '--input', '-'], '{"head":"甲"}']);
  assert.deepEqual(await github.rest('POST', 'a', {}), { status: 204, data: null });
  assert.deepEqual(await github.rest('POST', 'a', {}), { status: 409, data: null, message: 'gh api -i：gh: Merge conflict (HTTP 409)' });
  assert.equal(meter.lastHour(), 3);
});

test('GitHub 連不上照樣丟錯；問幾次看 GitHub 回的剩餘額度，不寫死 560 次（#6945）', async () => {
  const down = createGithub({ exec: async () => Promise.reject(new Error('gh api：timeout')) });
  await assert.rejects(down.rest('GET', 'a'), /timeout/);

  let left = 602;
  const reset = Math.floor(Date.now() / 1000) + 1800;
  const github = createGithub({
    exec: async (file, args) => {
      left -= 1;
      const kind = args.includes('graphql') ? 'graphql' : 'core';
      return `HTTP/2.0 200 OK\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: ${left}\r\nX-Ratelimit-Reset: ${reset}\r\nX-Ratelimit-Resource: ${kind}\r\n\r\n{"data":{"a":1}}`;
    },
  });
  for (let i = 0; i < 602; i += 1) assert.deepEqual(await github.graphql('q'), { a: 1 });
  await assert.rejects(github.graphql('q'), /GraphQL 額度用完了/);
  assert.equal(left, 0);
  left = 9;
  assert.equal((await github.rest('GET', 'a')).status, 200);
});
