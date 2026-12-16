// 電腦版意外關閉後重新開啟（#3220，追蹤 #3217）：relay 的 app_crash_notice 動作只帶節點（取自金鑰），不收任何用戶端參數。
import { assert, assertEquals } from "jsr:@std/assert@1";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
const start = src.indexOf('if (action === "app_crash_notice" && req.method === "POST") {');
const code = start >= 0 ? src.slice(start, src.indexOf("\n  }\n", start)) : "";

Deno.test("app_crash_notice：POST 動作存在，只呼叫一支 RPC，參數只有節點", () => {
  assert(start >= 0, "找不到 app_crash_notice 動作");
  // 只算「直接呼叫資料庫函式」（函式名是字串）；推播那一行裡轉傳 rpc 的包裝不算
  assertEquals((code.match(/db\.rpc\("/g) ?? []).length, 1);
  assert(code.includes('db.rpc("asn_relay_app_crash_notice", { p_node: me.id })'));
});

Deno.test("app_crash_notice：通知真的寄出了才問資料庫要不要推，沿用夥伴在等你那一種（固定文字），收件人只由伺服器端用金鑰所屬節點查", () => {
  const pushes = [...code.matchAll(/pushNotice\(([^)]*)\)/g)].map((m) => m[1].trim());
  assertEquals(pushes, ["me.id"]);
  assert(code.includes('if (data?.notify === "sent") pushNotice(me.id);'), "只有 notify=sent 才問要不要推");
  assert(code.indexOf("await ring(t)") < code.indexOf("pushNotice("), "先敲門鈴，再推播");
  assertEquals(code.includes("notifyPush("), false, "不自己決定推播");
  assertEquals(code.includes("p_user"), false, "不自己組收件人");
  assert(src.includes("signal.background(pushNoticeIfDue({ rpc, fcm }, nodeId, kind, messageId));"), "推播放背景跑，不拖慢也不影響回應");
});

Deno.test("app_crash_notice：不讀請求內容、不碰 kind，錯誤碼與 outbox_bad_notice 一致", () => {
  assert(!/req\.json|req\.text|body/.test(code), "不收任何參數");
  assert(!/\bkind\b/.test(code));
  assert(code.includes('json(403, { error: "forbidden" })'));
  assert(code.includes('json(400, { error: data.error })'));
  assert(code.includes('json(500, { error: "internal" })'));
  assert(code.includes('json(200, { ok: true, notify: data?.notify ?? "skipped" })'));
});

Deno.test("app_crash_notice：資料庫回來的門鈴頻道逐一敲（去重、只收非空字串）", () => {
  assert(code.includes("bell_topics"));
  assert(code.includes("await ring(t)"));
  assert(code.includes("new Set<string>"));
});

Deno.test("app_crash_notice：只給節點金鑰，網頁版不能呼叫", () => {
  assert(WEB_DENIED_ACTIONS.has("app_crash_notice"), "要列在網頁明確不能做的動作清單");
  assert(!WEB_ALLOWED_ACTIONS.has("app_crash_notice"));
});
