// 執行：SUPABASE_URL=http://x SUPABASE_SERVICE_ROLE_KEY=x deno test -A supabase/functions/
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type AgentInboxDeps, handleAgentInbox, parseAgentName } from "./agent_inbox.ts";
import { latestFunction } from "./migration_function_test.ts";

const U = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
type Row = { id: string; to_node: string; to_agent: string | null; acked: boolean };

// 照資料庫 asn_relay_inbox_agent／asn_relay_ack_agent 的語意做的記憶體假資料庫（to_node 與 to_agent 精確相等；null 不等於任何字串）
function fakeDb(rows: Row[]) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: AgentInboxDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      if (fn === "asn_relay_inbox_agent") {
        return Promise.resolve({ data: rows.filter((r) => r.to_node === args.p_node && r.to_agent === args.p_agent && !r.acked).map((r) => ({ id: r.id, to_agent: r.to_agent })), error: null });
      }
      if (fn === "asn_relay_ack_agent") {
        let n = 0;
        for (const r of rows) {
          if (r.to_node === args.p_node && r.to_agent === args.p_agent && (args.p_ids as string[]).includes(r.id) && !r.acked) { r.acked = true; n++; }
        }
        return Promise.resolve({ data: n, error: null });
      }
      return Promise.resolve({ data: null, error: "unknown fn" });
    },
  };
  return { deps, calls };
}
const seed = (): Row[] => [
  { id: U(1), to_node: "H", to_agent: "H-甲", acked: false },
  { id: U(2), to_node: "H", to_agent: "H-乙", acked: false },
  { id: U(3), to_node: "H", to_agent: null, acked: false },   // 總機信
  { id: U(4), to_node: "X", to_agent: "H-甲", acked: false },  // 別的節點同名視窗
];

Deno.test("inbox agent=：只回寄給該視窗的信，不含別的視窗、總機信、別的節點", async () => {
  const { deps } = fakeDb(seed());
  const r = await handleAgentInbox(deps, { id: "H" }, "inbox", "H-甲");
  assertEquals(r.status, 200);
  assertEquals((r.body as { messages: { id: string }[] }).messages.map((m) => m.id), [U(1)]);
});

Deno.test("ack agent=：A 視窗 ack 不到 B 視窗的信，也 ack 不到總機信與別節點的信", async () => {
  const rows = seed();
  const { deps } = fakeDb(rows);
  const r = await handleAgentInbox(deps, { id: "H" }, "ack", "H-甲", { ids: [U(1), U(2), U(3), U(4)] });
  assertEquals(r.status, 200);
  assertEquals((r.body as { acked: number }).acked, 1);
  assertEquals(rows.map((x) => x.acked), [true, false, false, false]);
});

Deno.test("節點一律取自金鑰（me.id），agent 參數改不了節點", async () => {
  const { deps, calls } = fakeDb(seed());
  await handleAgentInbox(deps, { id: "H" }, "inbox", "H-甲");
  await handleAgentInbox(deps, { id: "H" }, "ack", "H-甲", { ids: [U(1)] });
  assertEquals(calls.map((c) => [c.fn, c.args.p_node, c.args.p_agent]), [["asn_relay_inbox_agent", "H", "H-甲"], ["asn_relay_ack_agent", "H", "H-甲"]]);
});

Deno.test("agent 空白或格式不對 → 400，不碰資料庫（不會退化成整個節點信箱）", async () => {
  const { deps, calls } = fakeDb(seed());
  for (const bad of ["", null, undefined, " H-甲", "H-甲 ", "a\nb", "x".repeat(101), 5]) {
    assertEquals((await handleAgentInbox(deps, { id: "H" }, "inbox", bad)).status, 400, String(bad));
    assertEquals((await handleAgentInbox(deps, { id: "H" }, "ack", bad, { ids: [U(1)] })).status, 400, String(bad));
  }
  assertEquals(calls.length, 0);
  assertEquals(parseAgentName("H-工頭-2"), "H-工頭-2");
});

Deno.test("ack 的 ids 格式：非 uuid、超過 100 個、不是陣列都 400", async () => {
  const { deps, calls } = fakeDb(seed());
  for (const b of [{ ids: ["x"] }, { ids: Array(101).fill(U(1)) }, { ids: "a" }, null, {}]) {
    assertEquals((await handleAgentInbox(deps, { id: "H" }, "ack", "H-甲", b)).status, 400);
  }
  assertEquals(calls.length, 0);
});

// 守門：隔離的真正執行者是 SQL；兩支函式的現行定義都必須限定呼叫節點，且沒帶夥伴編號時用 to_agent = p_agent 精確比對、
// 帶編號時只走 relay.mail_of_partner，編號要先核對屬於呼叫節點（拿掉任一項就紅）
Deno.test("現行 SQL：inbox 與 ack 都限定 to_node = p_node，名字精確比對 to_agent = p_agent、編號只走 mail_of_partner，且不碰 to_agent is null", async () => {
  for (const suffix of ["inbox_agent", "ack_agent"]) {
    const body = (await latestFunction(suffix)).split("\n").map((l) => l.replace(/--.*$/, "")).join("\n").replace(/\s+/g, " ");
    assert(
      /where m\.to_node = p_node and (m\.id = any\(p_ids\) and )?m\.acked_at is null and case when p_partner_id is null then m\.to_agent = p_agent else relay\.mail_of_partner\(m\.to_node, m\.to_agent, m\.to_partner_id, p_partner_id\) end/.test(body),
      `${suffix} 缺 to_node = p_node 與名字／編號的比對條件`,
    );
    assert(
      body.includes("elsif not exists (select 1 from relay.partners p where p.partner_id = p_partner_id and p.node = p_node) then"),
      `${suffix} 缺編號屬於呼叫節點的核對`,
    );
    assert(!/to_agent is null|coalesce\((m\.)?to_agent|or (m\.)?to_agent/i.test(body), `${suffix} 不可放行 to_agent 為空`);
  }
});

// ---- inbox_peek（asn-cli recv --peek）：只看不收 ----

Deno.test("inbox_peek：只呼叫唯讀的 asn_relay_inbox_peek，節點取自金鑰，不碰 inbox／ack、不改任何信的狀態", async () => {
  const rows = seed();
  const before = JSON.stringify(rows);
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: AgentInboxDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      const mine = rows.filter((r) => r.to_node === args.p_node && r.to_agent === args.p_agent && !r.acked);
      return Promise.resolve({ data: { count: mine.length, messages: mine.map((r) => ({ id: r.id })) }, error: null });
    },
  };
  const r = await handleAgentInbox(deps, { id: "H" }, "inbox_peek", "H-甲");
  assertEquals(r.status, 200);
  assertEquals((r.body as { count: number }).count, 1);
  assertEquals(calls.map((c) => [c.fn, c.args.p_node, c.args.p_agent]), [["asn_relay_inbox_peek", "H", "H-甲"]]);
  assertEquals(JSON.stringify(rows), before); // 信的狀態一個位元都沒變
});

Deno.test("inbox_peek：agent 格式不對 → 400，不碰資料庫；資料庫錯誤 → 500", async () => {
  const { deps, calls } = fakeDb(seed());
  for (const bad of ["", null, undefined, " H-甲", "a\nb", "x".repeat(101)]) {
    assertEquals((await handleAgentInbox(deps, { id: "H" }, "inbox_peek", bad)).status, 400, String(bad));
  }
  assertEquals(calls.length, 0);
  const r = await handleAgentInbox(deps, { id: "H" }, "inbox_peek", "H-甲"); // fakeDb 不認得 peek 函式 → error
  assertEquals(r.status, 500);
});

// ---- 用夥伴編號指定視窗（#2479 B1）----

const PID = "p_0123456789abcdef0123";
// 記下呼叫、照 data 回應的假資料庫
function recorder(data: unknown) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: AgentInboxDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data, error: null });
    },
  };
  return { deps, calls };
}

Deno.test("沒帶 partner_id（undefined 或 null）：送給資料庫的參數鍵與以前完全相同", async () => {
  for (const none of [undefined, null]) {
    const { deps, calls } = recorder([]);
    await handleAgentInbox(deps, { id: "H" }, "inbox", "H-甲", undefined, none);
    await handleAgentInbox(deps, { id: "H" }, "inbox_peek", "H-甲", undefined, none);
    await handleAgentInbox(deps, { id: "H" }, "ack", "H-甲", { ids: [U(1)] }, none);
    assertEquals(calls.map((c) => c.args), [
      { p_node: "H", p_agent: "H-甲" },
      { p_node: "H", p_agent: "H-甲" },
      { p_node: "H", p_agent: "H-甲", p_ids: [U(1)] },
    ]);
  }
});

Deno.test("沒帶 partner_id 時資料庫回什麼就照舊回，不因內容變成 404", async () => {
  assertEquals(await handleAgentInbox(recorder(-1).deps, { id: "H" }, "ack", "H-甲", { ids: [U(1)] }), { status: 200, body: { acked: -1 } });
  assertEquals((await handleAgentInbox(recorder({ error: "not_found" }).deps, { id: "H" }, "inbox", "H-甲")).status, 200);
});

Deno.test("帶 partner_id：節點取自金鑰、名字參數不看也不必給，信原樣回", async () => {
  const mail = [{ id: U(1), to_partner_id: PID, from_partner_id: null }];
  for (const agent of [null, undefined, "", " 不合格 ", "H-甲"]) {
    const { deps, calls } = recorder(mail);
    const r = await handleAgentInbox(deps, { id: "H" }, "inbox", agent, undefined, PID);
    assertEquals(r, { status: 200, body: { messages: mail } }, String(agent));
    assertEquals(calls, [{ fn: "asn_relay_inbox_agent", args: { p_node: "H", p_agent: null, p_partner_id: PID } }]);
  }
  const peek = recorder({ count: 1, messages: mail });
  assertEquals(await handleAgentInbox(peek.deps, { id: "H" }, "inbox_peek", null, undefined, PID), { status: 200, body: { count: 1, messages: mail } });
  assertEquals(peek.calls, [{ fn: "asn_relay_inbox_peek", args: { p_node: "H", p_agent: null, p_partner_id: PID } }]);
  const ack = recorder(1);
  assertEquals(await handleAgentInbox(ack.deps, { id: "H" }, "ack", null, { ids: [U(1)] }, PID), { status: 200, body: { acked: 1 } });
  assertEquals(ack.calls, [{ fn: "asn_relay_ack_agent", args: { p_node: "H", p_agent: null, p_partner_id: PID, p_ids: [U(1)] } }]);
});

Deno.test("partner_id 格式不對 → 400，不碰資料庫、不退回用名字收", async () => {
  const { deps, calls } = recorder([]);
  for (const bad of ["", "p_", "p_0123456789ABCDEF0123", "p_0123456789abcdef012", `${PID}0`, ` ${PID}`, "H-甲", 5, {}]) {
    for (const action of ["inbox", "inbox_peek", "ack"] as const) {
      const r = await handleAgentInbox(deps, { id: "H" }, action, "H-甲", { ids: [U(1)] }, bad);
      assertEquals(r, { status: 400, body: { error: "bad_partner_id" } }, `${action} ${String(bad)}`);
    }
  }
  assertEquals(calls.length, 0);
});

Deno.test("資料庫說這個編號不是呼叫節點的夥伴 → 404 partner_not_found", async () => {
  const want = { status: 404, body: { error: "partner_not_found" } };
  assertEquals(await handleAgentInbox(recorder({ error: "not_found" }).deps, { id: "H" }, "inbox", null, undefined, PID), want);
  assertEquals(await handleAgentInbox(recorder({ error: "not_found" }).deps, { id: "H" }, "inbox_peek", null, undefined, PID), want);
  assertEquals(await handleAgentInbox(recorder(-1).deps, { id: "H" }, "ack", null, { ids: [U(1)] }, PID), want);
});

Deno.test("relay/index.ts：三條視窗收信路由都把 partner_id 傳下去；只帶 partner_id 的 inbox／ack 不會落到節點信箱", async () => {
  const src = (await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url))).replace(/\r\n/g, "\n");
  for (const action of ["inbox", "ack"]) {
    assert(src.includes(`if (action === "${action}" && req.method === "${action === "inbox" ? "GET" : "POST"}" && (url.searchParams.has("agent") || url.searchParams.has("partner_id"))) {`), action);
  }
  assertEquals(src.split('url.searchParams.get("partner_id"))').length - 1, 3);
});

// 守門：peek 的 SQL 必須是純讀取（拿掉 stable、或加進 update／delivered_at 就紅），且用 to_node + to_agent 精確比對
Deno.test("20261022030000_inbox_peek.sql：stable、只有 select、不寫任何狀態、精確比對視窗名", async () => {
  const sql = (await Deno.readTextFile(new URL("../../migrations/20261022030000_inbox_peek.sql", import.meta.url))).replace(/\r\n/g, "\n");
  const start = sql.indexOf("function public.irori_relay_inbox_peek(");
  assert(start >= 0);
  const body = sql.slice(start, sql.indexOf("$function$;", sql.indexOf("as $function$", start)));
  const code = body.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
  assert(/\bstable\b/i.test(code), "必須宣告 stable");
  assert(!/\b(update|insert|delete|truncate|perform)\b/i.test(code), "peek 不可寫入任何東西");
  assert(!/delivered_at|acked_at\s*=/i.test(code), "peek 不可碰 delivered_at／改 acked_at");
  assert(/to_node = p_node and m\.to_agent = p_agent/.test(code), "缺 to_node = p_node and to_agent = p_agent");
  assert(!/to_agent is null|coalesce\(m?\.?to_agent|or m?\.?to_agent/i.test(code), "不可放行 to_agent 為空");
});

Deno.test("20261130300000_inbox_partner_id.sql 的 peek：仍是 stable、只有 select、限定呼叫節點", async () => {
  const sql = (await Deno.readTextFile(new URL("../../migrations/20261130300000_inbox_partner_id.sql", import.meta.url))).replace(/\r\n/g, "\n");
  const start = sql.indexOf("create or replace function public.asn_relay_inbox_peek(");
  assert(start >= 0);
  const body = sql.slice(start, sql.indexOf("$function$;", sql.indexOf("as $function$", start)));
  assert(/\bstable\b/i.test(body), "必須宣告 stable");
  assert(!/\b(update|insert|delete|truncate|perform)\b/i.test(body), "peek 不可寫入任何東西");
  assert(!/delivered_at|acked_at\s*=/i.test(body), "peek 不可碰 delivered_at／改 acked_at");
  assertEquals(body.split("where m.to_node = p_node and m.acked_at is null").length - 1, 2, "筆數與清單兩個查詢都限定呼叫節點");
});

// 守門：relay 的 inbox_peek 路由與 handler 的 peek 分支只能走 peek，不得呼叫會 ack 或設 delivered_at 的函式
Deno.test("relay/index.ts 與 agent_inbox.ts：inbox_peek 路徑絕不 ack、不走 inbox 函式", async () => {
  const lf = (s: string) => s.replace(/\r\n/g, "\n"); // 工作樹可能是 CRLF
  const src = lf(await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url)));
  const i = src.indexOf('action === "inbox_peek"');
  assert(i >= 0, "缺 inbox_peek 路由");
  const block = src.slice(i, src.indexOf("\n  }\n", i));
  assert(block.includes('"inbox_peek"') && !/"ack"|asn_relay_inbox\b|asn_relay_ack/.test(block), "peek 路由不可 ack 或走會設 delivered_at 的函式");
  const h = lf(await Deno.readTextFile(new URL("./agent_inbox.ts", import.meta.url)));
  const j = h.indexOf('if (action === "inbox_peek")');
  assert(j >= 0, "handler 缺 peek 分支");
  const hb = h.slice(j, h.indexOf("\n  }\n", j));
  assert(hb.includes("asn_relay_inbox_peek") && !/asn_relay_ack|asn_relay_inbox_agent|"asn_relay_inbox"/.test(hb), "peek 分支不可呼叫 ack／inbox 函式");
});
