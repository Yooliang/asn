// 只給測試用（relay/index.ts 沒有引用它，不會部署）：把線上進入點整支跑起來，只換掉對外連線。
// 資料庫呼叫和門鈴廣播都走 fetch，這裡接住 fetch；金鑰驗證、路由、參數檢查、回應碼都是部署出去的原樣。

// deno-lint-ignore no-explicit-any
type Json = any;
export type EntryFake = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>) => Promise<void>;
  other?: (path: string, req: Request) => Promise<Response | null>;
  settle?: true | (() => Promise<unknown>);
};
export type EntryWho = { tenant: string; node: string };
export type EntryResult = { status: number; body: Json; contentType: string | null };

const BASE = "http://relay.test";
const GET_ACTIONS = new Set(["whoami", "list", "inbox"]);

let outbound: ((req: Request) => Promise<Response>) | null = null;
// 資料庫用戶端在進入點載入時就記住 fetch，所以交給它的是這個固定的轉手函式
const relayFetch: typeof fetch = (input, init) =>
  outbound ? outbound(new Request(input, init)) : Promise.reject(new Error("測試沒有接這個對外連線"));

async function loadEntry(): Promise<(req: Request) => Promise<Response>> {
  const env = { SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: "test-service-key" };
  const before = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const realServe = Deno.serve, realFetch = globalThis.fetch;
  let handler: ((req: Request) => Promise<Response>) | null = null;
  Deno.serve = ((h: (req: Request) => Promise<Response>) => { handler = h; return {}; }) as unknown as typeof Deno.serve;
  globalThis.fetch = relayFetch;
  try {
    await import("../relay/index.ts");
  } finally {
    Deno.serve = realServe;
    globalThis.fetch = realFetch;
    for (const [k, v] of before) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
  if (!handler) throw new Error("進入點沒有註冊處理函式");
  return handler;
}

const handle = await loadEntry();

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body ?? null), { status, headers: { "content-type": "application/json" } });

export async function relayCall(
  fake: EntryFake, who: EntryWho | null, action: string, body: Json = {}, auth: Record<string, string> = { "x-relay-key": "test-node-key" },
): Promise<EntryResult> {
  const realFetch = globalThis.fetch;
  outbound = async (req) => {
    const path = new URL(req.url).pathname;
    const fn = path.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
    if (fn === "asn_relay_auth") return reply(200, who ? [{ id: who.node, tenant_id: who.tenant, bell_topic: "b", role: "owner" }] : []);
    if (fn) {
      const r = await fake.rpc(fn, JSON.parse((await req.text()) || "{}"));
      return r.error ? reply(400, r.error) : reply(200, r.data);
    }
    if (path === "/realtime/v1/api/broadcast") {
      for (const m of (await req.json()).messages) await fake.ring(m.topic, m.payload);
      return new Response(null, { status: 202 });
    }
    const answered = await fake.other?.(path, req);
    if (answered) return answered;
    throw new Error(`測試沒有接這個對外連線：${path}`);
  };
  globalThis.fetch = relayFetch;
  const runtime = globalThis as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } };
  const background: Promise<unknown>[] = [];
  const collect = fake.settle === true;
  if (collect) runtime.EdgeRuntime = { waitUntil: (p) => void background.push(p) };
  try {
    const get = GET_ACTIONS.has(action);
    const res = await handle(new Request(`${BASE}/relay?action=${action}`, {
      method: get ? "GET" : "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: get ? undefined : JSON.stringify(body),
    }));
    const out = { status: res.status, body: await res.json(), contentType: res.headers.get("content-type") };
    for (let i = 0; i < background.length; i += 1) await background[i];
    if (typeof fake.settle === "function") await fake.settle();
    return out;
  } finally {
    if (collect) delete runtime.EdgeRuntime;
    globalThis.fetch = realFetch;
    outbound = null;
  }
}
