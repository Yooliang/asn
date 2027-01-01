import { assertEquals } from "jsr:@std/assert@1";
import { handleLinkGone, LINK_GONE_HEADER, LINK_GONE_MAX_BYTES, LINK_GONE_MAX_NODES, LINK_GONE_SCOPE } from "./link_gone.ts";
import { bodyHash, LINK_INTERNAL_SECRET_ENV } from "./link_internal.ts";
import { LINK_UPLINK_SCOPE } from "./link_uplink.ts";
import { signHs256 } from "./presence_token.ts";

const SECRET = "link-internal-test-".padEnd(40, "i");
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const NOW = 1_767_000_000_000;
const SEC = NOW / 1000;
const LOST = [{ node: "PC1", at_ms: NOW - 60_000 }];

type More = { secret?: string | null; signWith?: string; claims?: Record<string, unknown>; raw?: string; sent?: string; method?: string; token?: string | null; error?: unknown };

async function call(more: More = {}) {
  const asked: unknown[] = [];
  const raw = more.raw ?? JSON.stringify({ v: 1, nodes: LOST });
  const claims = { asn_scope: LINK_GONE_SCOPE, asn_tenant: TENANT, jti: "j1", iat: SEC, exp: SEC + 30, bh: await bodyHash(raw), ...more.claims };
  const token = more.token === undefined ? await signHs256(more.signWith ?? SECRET, claims) : more.token;
  const method = more.method ?? "POST";
  const res = await handleLinkGone({
    env: (k) => k === LINK_INTERNAL_SECRET_ENV ? (more.secret === undefined ? SECRET : more.secret ?? undefined) : undefined,
    now: () => NOW,
    rpc: (fn: string, args: Record<string, unknown>) => {
      asked.push([fn, args]);
      return Promise.resolve({ data: 1, error: more.error ?? null });
    },
  }, new Request("https://x.test/relay?action=link_gone", { method, headers: token === null ? {} : { [LINK_GONE_HEADER]: token }, ...(method === "POST" ? { body: more.sent ?? raw } : {}) }));
  await res.body?.cancel();
  return { status: res.status, asked };
}

Deno.test("#8822 斷線回報：憑證對就交給資料庫，帳號只看憑證、只帶編號和時間", async () => {
  const raw = JSON.stringify({ v: 1, tenant: "別的帳號", nodes: [{ ...LOST[0], extra: 1 }] });
  assertEquals(await call({ raw }), { status: 200, asked: [["asn_relay_link_gone", { p_tenant: TENANT, p_nodes: LOST }]] });
});

Deno.test("#8822 斷線回報：沒憑證、沒設機密、別的機密、別種用途、過期、太長、內容被換、不是 POST，一律 401 且不碰資料庫", async () => {
  const bad: Record<string, More> = {
    沒憑證: { token: null }, 沒設機密: { secret: null }, 別的機密: { signWith: "z".repeat(40) },
    上行憑證: { claims: { asn_scope: LINK_UPLINK_SCOPE } }, 過期: { claims: { iat: SEC - 40, exp: SEC - 10 } }, 效期太長: { claims: { exp: SEC + 61 } },
    沒帳號: { claims: { asn_tenant: undefined } }, 內容被換: { sent: JSON.stringify({ v: 1, nodes: [{ node: "PC2", at_ms: NOW }] }) }, 讀取: { method: "GET" },
  };
  for (const [name, more] of Object.entries(bad)) assertEquals(await call(more), { status: 401, asked: [] }, name);
});

Deno.test("#8822 斷線回報：內容不對回 400、太大回 413；資料庫出錯回 500 讓常駐層再試", async () => {
  const many = Array.from({ length: LINK_GONE_MAX_NODES + 1 }, (_, i) => ({ node: `n${i}`, at_ms: NOW }));
  for (const nodes of [undefined, [], "PC1", many, [{ node: "a b", at_ms: NOW }], [{ node: "PC1" }], [{ node: "PC1", at_ms: "1" }], [{ node: "PC1", at_ms: 0 }]]) {
    assertEquals(await call({ raw: JSON.stringify({ v: 1, nodes }) }), { status: 400, asked: [] }, JSON.stringify(nodes)?.slice(0, 60));
  }
  assertEquals((await call({ raw: "not json" })).status, 400);
  assertEquals(await call({ raw: "x".repeat(LINK_GONE_MAX_BYTES + 1) }), { status: 413, asked: [] });
  assertEquals((await call({ error: { message: "boom" } })).status, 500);
});

Deno.test("#8822 斷線回報：一次收得下兩百台，兩百零一台退回", async () => {
  const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ node: `n${i}`, at_ms: NOW }));
  const ok = await call({ raw: JSON.stringify({ v: 1, nodes: nodes(200) }) });
  assertEquals([ok.status, ok.asked.length], [200, 1]);
  assertEquals(await call({ raw: JSON.stringify({ v: 1, nodes: nodes(201) }) }), { status: 400, asked: [] });
});

Deno.test("#8822 斷線回報：資料庫出錯要留紀錄，不寫是哪一台；沒出錯不寫", async () => {
  const real = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => {
    said.push(a.map(String).join(" "));
  };
  try {
    await call();
    assertEquals(said, []);
    await call({ error: { message: `boom ${LOST[0].node}` } });
    assertEquals(said, ["link_gone failed"]);
  } finally {
    console.error = real;
  }
});
