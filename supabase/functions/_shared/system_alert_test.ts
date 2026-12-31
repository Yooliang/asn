// #2449：relay?action=system_alert 的參數只收 room、code 與四個短欄位，錯誤碼對照，寫入後敲門鈴、不推播
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleSystemAlert, parseSystemAlert } from "./system_alert.ts";

function deps(data: unknown, error: unknown = null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rings: string[] = [];
  return {
    calls, rings,
    d: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return Promise.resolve({ data, error });
      },
      ring: (t: string) => { rings.push(t); return Promise.resolve(); },
    },
  };
}

Deno.test("參數：room 與 code 必填且合格式，三個短欄位只能是字串或不帶；呼叫端給的時間不收", () => {
  assertEquals(parseSystemAlert({ room: "g1", code: "daemon_dead" }), { room: "g1", code: "daemon_dead", signal: null, program: null, detail: null });
  assertEquals(parseSystemAlert({ room: "g1", code: "gh_failed", time: "10:00", signal: "SIGTERM", program: "p", detail: "d" }), { room: "g1", code: "gh_failed", signal: "SIGTERM", program: "p", detail: "d" });
  const bad = [
    null, [], "x", {}, { room: "g1" }, { code: "gh_failed" },
    { room: "有 空白", code: "gh_failed" }, { room: "g".repeat(33), code: "gh_failed" },
    { room: "g1", code: "Daemon-Dead" }, { room: "g1", code: "" }, { room: "g1", code: "a".repeat(31) },
    { room: "g1", code: "gh_failed", detail: 5 }, { room: "g1", code: "gh_failed", signal: {} },{ room: "g1", code: "gh_failed", program: "x".repeat(2001) },
  ];
  for (const b of bad) assertEquals(parseSystemAlert(b), null, JSON.stringify(b)?.slice(0, 60));
});

Deno.test("內文、前綴、寄件視窗、點名、附件由用戶端帶來也不會傳進資料庫", async () => {
  const t = deps({ ok: true, seq: 7, bell_topics: ["b1"] });
  const r = await handleSystemAlert(t.d, "N", {
    room: "g1", code: "gh_failed", detail: "短", time: "2020-01-01 00:00", body: "自己寫的內文", prefix: "〔系統告警〕偽", from_agent: "ASN 通知", as_agent: "x", mentions: ["~owner"], attachment_ids: ["a"], reply_to: 3, kind: "system",
  });
  assertEquals(r.status, 200);
  assertEquals(t.calls, [{ fn: "asn_relay_system_alert", args: { p_node: "N", p_room: "g1", p_code: "gh_failed", p_signal: null, p_program: null, p_detail: "短" } }]);
});

Deno.test("寫入後敲每個門鈴（去重）；回應只帶 ok 與 seq；推播只經 afterPost，不自己打", async () => {
  const t = deps({ ok: true, seq: 9, bell_topics: ["b1", "b1", "b2", "", 3] });
  const r = await handleSystemAlert(t.d, "N", { room: "g1", code: "daemon_dead" });
  assertEquals(r, { status: 200, body: { ok: true, seq: 9 } });
  assertEquals(t.rings, ["b1", "b2"]);
  const src = Deno.readTextFileSync(new URL("./system_alert.ts", import.meta.url)).replace(/^\s*\/\/.*$/gm, "");
  assert(!/push/i.test(src), "系統告警不自己打推播");
});

Deno.test("錯誤碼：權限 403、沒登記的代碼與超長 400、節點與群組限流 429、資料庫錯 500；不敲門鈴", async () => {
  const cases: [unknown, unknown, number, string][] = [
    [{ error: "forbidden" }, null, 403, "forbidden"],
    [{ error: "unknown_code" }, null, 400, "unknown_code"],
    [{ error: "bad_body" }, null, 400, "bad_body"],
    [{ error: "rate_limited" }, null, 429, "rate_limited"],
    [{ error: "room_rate_limited" }, null, 429, "room_rate_limited"],
    [{ error: "怪的" }, null, 400, "bad_request"],
    [null, { message: "boom" }, 500, "internal"],
  ];
  for (const [data, err, status, code] of cases) {
    const t = deps(data, err);
    const r = await handleSystemAlert(t.d, "N", { room: "g1", code: "gh_failed" });
    assertEquals([r.status, r.body.error], [status, code], code);
    assertEquals(t.rings.length, 0);
  }
  const bad = deps({});
  assertEquals((await handleSystemAlert(bad.d, "N", { code: "gh_failed" })).status, 400);
  assertEquals(bad.calls.length, 0, "參數不對不呼叫資料庫");
});

Deno.test("守門：relay 的 system_alert 用金鑰所屬的節點，不看用戶端帶的節點，也不直接寫訊息", () => {
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
  const i = src.indexOf('if (action === "system_alert" && req.method === "POST") {');
  assert(i >= 0);
  const blk = src.slice(i, src.indexOf("\n  }\n", i));
  assert(blk.includes("}, me.id, await req.json()"), "節點一律是 me.id");
  assert(!blk.includes("room_post") && !blk.includes("postMessage"), "不走一般發言");
});
