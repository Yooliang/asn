import { assertEquals } from "jsr:@std/assert@1";
import { SIGN_HEADER, signedArgs, signedUserId } from "./owner_sign.ts";

const UID = "11111111-2222-3333-4444-555555555555";
const TOKEN = "a".repeat(40) + ".b.c";
const okVerify = (token: string) => Promise.resolve(token === TOKEN ? { id: UID, email: null, name: null } : null);

Deno.test("有效憑證：回使用者 id", async () => {
  assertEquals(await signedUserId(okVerify, `Bearer ${TOKEN}`), UID);
});

Deno.test("沒帶、格式不對、驗證不過：回 null（不擋寄送）", async () => {
  assertEquals(await signedUserId(okVerify, null), null);
  assertEquals(await signedUserId(okVerify, ""), null);
  assertEquals(await signedUserId(okVerify, TOKEN), null);
  assertEquals(await signedUserId(okVerify, "Bearer short"), null);
  assertEquals(await signedUserId(okVerify, `Bearer ${"z".repeat(40)}`), null);
});

Deno.test("驗證時丟錯或回不合格的 id：回 null", async () => {
  assertEquals(await signedUserId(() => Promise.reject(new Error("boom")), `Bearer ${TOKEN}`), null);
  assertEquals(await signedUserId(() => Promise.resolve({ id: "not-a-uuid", email: null, name: null }), `Bearer ${TOKEN}`), null);
});

Deno.test("signedArgs：有 id 才帶 p_signed_user", () => {
  assertEquals(signedArgs(UID), { p_signed_user: UID });
  assertEquals(signedArgs(null), {});
});

// index.ts 是 Deno.serve 入口、無法直接 import，這裡守「真的接上了」，並守「節點金鑰驗證仍在簽章之前」
Deno.test("relay 的 send 與 room_post 接上本人簽章，且在節點金鑰驗證之後", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assertEquals(SIGN_HEADER, "x-asn-user");
  const keyAuth = src.indexOf('db.rpc("asn_relay_auth"');
  const sendAt = src.indexOf('action === "send" && req.method');
  const roomAt = src.indexOf('action?.startsWith("room_")');
  assertEquals(keyAuth > 0 && sendAt > keyAuth && roomAt > keyAuth, true);
  const send = src.slice(sendAt, src.indexOf("// 遠端開視窗"));
  assertEquals(send.includes("signedUserId(") && send.includes("...signedArgs("), true);
  assertEquals(send.indexOf("signedUserId(") < send.indexOf("sendWithClientId("), true);
  const room = src.slice(roomAt);
  // 群組第一期起，room_post／room_read／room_list 的簽章經 groups.ts 的 signedRpc 帶 p_signed_user（對照表含 asn_relay_room_post）
  assertEquals(room.includes("signedUserId(") && room.includes("signedRpc("), true);
  const groups = await Deno.readTextFile(new URL("./groups.ts", import.meta.url));
  assertEquals(/asn_relay_room_post: "asn_relay_room_post"/.test(groups) && groups.includes("p_signed_user: signed"), true);
});

Deno.test("#4384 網頁路線寄信照樣帶本人簽章：send 取簽章不看是不是網頁，寄信函式拿到的簽章參數與電腦、手機一樣", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const at = src.indexOf('action === "send" && req.method');
  const end = src.indexOf("if (action && LAUNCH_ACTIONS.has(action))", at);
  assertEquals(at > 0 && end > at, true);
  const send = src.slice(at, end);
  assertEquals(send.includes("const signed = await signedUserId(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER));"), true);
  assertEquals(send.includes("...signedArgs(signed),"), true);
  assertEquals(/\bweb\b/.test(send), false);
});

Deno.test("簽章標頭只在 send／room_post／launch／launchers／partner_op／partner_ops／secret_pending／secret_reply／acct_list／acct_switch／term_req_list／term_req_decide／perm_req_list／perm_req_decide／device_pair_*／term_view_start／term_view_report／read_sync／群組動作（group_*）／額度查詢代碼（acct_share_create／acct_share_revoke）／設備頁的網頁登入（device_web_*）讀取；room_read／room_list 也帶，斷線補漏 resume 讀群組時照 room_read 帶（#6215；其他動作不碰）／網頁路線的帳號動作（#4384，把登入憑證交給帳號處理）", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assertEquals(src.split("signedUserId(").length - 1, 15);
  assertEquals(src.split("signedUserState(").length - 1, 1);
  assertEquals(src.split("SIGN_HEADER").length - 1, 27);
});
