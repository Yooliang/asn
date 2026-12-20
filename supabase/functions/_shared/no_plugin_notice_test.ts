import { assert, assertEquals } from "jsr:@std/assert@1";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
const start = src.indexOf('if (action === "no_plugin_notice" && req.method === "POST") {');
const code = start >= 0 ? src.slice(start, src.indexOf("\n  }\n", start)) : "";

Deno.test("no_plugin_notice：POST 動作存在，只呼叫一支 RPC，參數只有節點", () => {
  assert(start >= 0, "找不到 no_plugin_notice 動作");
  assertEquals((code.match(/db\.rpc\("/g) ?? []).length, 1);
  assert(code.includes('db.rpc("asn_relay_no_plugin_notice", { p_node: me.id })'));
});

Deno.test("no_plugin_notice：優先序 50 且不給調，永遠推不了鎖屏，所以不問資料庫要不要推", () => {
  assertEquals(code.includes("pushNotice("), false);
  assertEquals(code.includes("notifyPush("), false);
  assertEquals(code.includes("p_user"), false, "不自己組收件人");
});

Deno.test("no_plugin_notice：不讀請求內容、不碰 kind，錯誤碼與 outbox_bad_notice 一致", () => {
  assert(!/req\.json|req\.text|body/.test(code), "不收任何參數");
  assert(!/\bkind\b/.test(code));
  assert(code.includes('json(403, { error: "forbidden" })'));
  assert(code.includes('json(400, { error: data.error })'));
  assert(code.includes('json(500, { error: "internal" })'));
  assert(code.includes('json(200, { ok: true, notify: data?.notify ?? "skipped" })'));
});

Deno.test("no_plugin_notice：資料庫回來的門鈴頻道逐一敲（去重、只收非空字串）", () => {
  assert(code.includes("bell_topics"));
  assert(code.includes("await ring(t)"));
  assert(code.includes("new Set<string>"));
});

Deno.test("no_plugin_notice：只給節點金鑰，網頁版不能呼叫", () => {
  assert(WEB_DENIED_ACTIONS.has("no_plugin_notice"), "要列在網頁明確不能做的動作清單");
  assert(!WEB_ALLOWED_ACTIONS.has("no_plugin_notice"));
});
