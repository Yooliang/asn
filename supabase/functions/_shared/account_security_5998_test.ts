import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCOUNT_SECURITY_START, accountSecurity, securityPatch } from "./account_security.ts";
import { handleAccountFlags, keepPhotoLocation } from "./account_flags.ts";
import { type AccountDeps, handleAccountAction } from "./account.ts";
import { type AttachDeps, handleAttachAction, type StorageDeps, webpMetaChunks } from "./attachments.ts";
import { webWriteBlocked } from "./web_session.ts";

const PILLOW_GPS_WEBP = "UklGRqIDAABXRUJQVlA4WAoAAAAIAAAAXwAAPwAAVlA4IEgCAACQDgCdASpgAEAAPm0ylUYkIyIhLBjqIIANiWYBBgGD4av+A6wS9XcPyc/G7oHeLvBOTD+HfaD7Vcgt5gP1m3UnrL/QA/W70xvZJ8plPAoAPYu9LOfmNzzhhxD8uPrS8UjcC4BVEt9LudR5NEIX2KuN1YEy8x6N1XuB+RRWAAD+7R8859zOx85Ru0PscEiFgrVxoCyvxqgBSqEXlovAmBqqfViVWxw//7R/leR72ipGbJ+5e9544t1O6nIuT/0hKA4yiqe4Ryhw+8MR2u6UsFKO1+dj88RzKSMAUwiWoRr2OgxPiIOFx2Xxr6EYJlUU4dZBU+QfQkgrcRditiviAyIE60du9jJaJGPbHlyGevRTeaWkzNCt8c6w214JKxWAKKVnFFHgwrtxHz8X7+d5WdEBcq59F8a/jzCbjJmQ1V3/vWdVa0zmbMVgHrHidgHUsd3CDLHSfzRO7XdOid0zslpS+ket3NX0PvmwS9RaKygs43rJMeDJAVVH3tEkcWn/PQ2fNz6ws+RkTdvlqY8+jQgDms3WCuJ0TIcfoyz0RJRMmI8ItGlfBNtOuaC/vcjBnlrnFJBmd85hCPcEuOQOkBNuSD3YEvh0ensOPWbniOk6SL2iTnV1fvAP/XwnLHWXFl+tNvMZBxP6A0MDYUP0c+jCBngHEUQhzfpHIXRYx8nyeJ/Sn9tVGVwD+n16all8r3PDQUorN06PB5iQK/zmElpluDvdK79GIxt6KgP3X7w66jcDf/eNhIecbc7UEuEQtiYyihkvb/gAAEVYSUY0AQAATU0AKgAAAAgABgEPAAIAAAAJAAAAVgEQAAIAAAAIAAAAYAESAAMAAAABAAEAAAEyAAIAAAAUAAAAaIdpAAQAAAABAAAAfIglAAQAAAABAAAAogAAAABBU04tdGVzdAAAUGhvbmUtMQAyMDI2OjEyOjI0IDEwOjAwOjAwAAABkAMAAgAAABQAAACOAAAAADIwMjY6MTI6MjQgMTA6MDA6MDAAAAcAAAABAAAABAICAAAAAQACAAAAAk4AAAAAAgAFAAAAAwAAAPwAAwACAAAAAkUAAAAABAAFAAAAAwAAARQABQABAAAAAQAAAAAABgAFAAAAAQAAASwAAAAAAAAAGQAAAAEAAAACAAAAAQAAA2AAAAAZAAAAeQAAAAEAAAAhAAAAAQAAAmkAAAAyAAAAGQAAAAI=";
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const UID = "11111111-1111-1111-1111-111111111111";
const AUTH = `Bearer ${"j".repeat(40)}`;
const ID = "00000000-0000-0000-0000-000000000042";

function account(reply: unknown) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const d: AccountDeps = {
    verifyJwt: () => Promise.resolve({ id: UID, email: "a@b.c", name: "擁有者" }),
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    sha256Hex: () => Promise.resolve("h"),
    newSecrets: () => ({ key: "k", bellTopic: "t" }),
  };
  return { d, calls };
}

const START = { keep_photo_location: false, remote_launch: true, mobile_view: true, perm_phone: true, remote_control: false, allow_switch: true, screen_reading: true };

Deno.test("#5998 帳號安全性設定的起始值只有一處（account_security_start.json）：傳圖保留位置、遠端控制關，開新夥伴、查看終端、權限框、切換帳號開", () => {
  assertEquals(ACCOUNT_SECURITY_START, START);
  assertEquals(accountSecurity({}), START);
  assertEquals(accountSecurity({ keep_photo_location: true, other: true }), { ...START, keep_photo_location: true });
  assertEquals(accountSecurity({ keep_photo_location: "true", mobile_view: false }), { ...START, mobile_view: false });
  for (const v of [null, undefined, [], "x", 1]) assertEquals(accountSecurity(v), null, JSON.stringify(v));
});

Deno.test("#5998 白名單守門：只收登記過的鍵、值一定是布林、不能是空的", () => {
  assertEquals(securityPatch({ keep_photo_location: true }), { keep_photo_location: true });
  assertEquals(securityPatch({ remote_launch: true, allow_switch: false }), { remote_launch: true, allow_switch: false });
  for (const bad of [{}, { keep_photo_location: "true" }, { keep_photo_location: 1 }, { keep_photo_location: true, allow_view_all: true }, { __proto__: true }, [true], "x", null]) {
    assertEquals(securityPatch(bad), null, JSON.stringify(bad));
  }
});

Deno.test("#5998 account_settings：改傳圖時保留位置存到帳號層，回應補齊起始值；不在白名單一律 400 且不碰資料庫", async () => {
  const t = account({ ai_wake_limit: 20, other_account_auto: true, security: { keep_photo_location: true } });
  const r = await handleAccountAction(t.d, "account_settings", AUTH, null, { security: { keep_photo_location: true } });
  assertEquals(r.status, 200);
  assertEquals((r.body as Record<string, unknown>).security, { ...START, keep_photo_location: true });
  assertEquals(t.calls[0], { fn: "asn_account_settings", args: { p_user: UID, p_ai_wake_limit: null, p_security: { keep_photo_location: true } } });
  for (const bad of [{ keep_photo_location: "yes" }, { allow_everything: true }, {}, [true], "on"]) {
    assertEquals((await handleAccountAction(t.d, "account_settings", AUTH, null, { security: bad })).status, 400, JSON.stringify(bad));
  }
  assertEquals(t.calls.length, 2);
  const read = account({ ai_wake_limit: 20, security: {} });
  assertEquals(((await handleAccountAction(read.d, "account_settings", AUTH, null, {})).body as Record<string, unknown>).security, START);
  assertEquals(read.calls[0].args, { p_user: UID, p_ai_wake_limit: null });
  const old = account({ ai_wake_limit: 20 });
  assertEquals("security" in ((await handleAccountAction(old.d, "account_settings", AUTH, null, {})).body as Record<string, unknown>), false, "舊資料庫沒回就不捏造");
});

Deno.test("#5998 網頁只能讀帳號安全性設定，帶了就擋", () => {
  assert(webWriteBlocked("account_settings", { security: { keep_photo_location: true } }));
  assert(!webWriteBlocked("account_settings", {}));
});

Deno.test("#5998 account_flags：同一個帳號的每台設備問到同一份安全性設定；不是物件就不回這一項", async () => {
  const rpc = (data: unknown) => (_fn: string, _a: Record<string, unknown>) => Promise.resolve({ data, error: null });
  for (const node of ["pc1", "phone1"]) {
    assertEquals(await handleAccountFlags({ rpc: rpc({ other_account_auto: true, security: { keep_photo_location: true } }) }, node), { status: 200, body: { other_account_auto: true, security: { ...START, keep_photo_location: true } } });
  }
  assertEquals((await handleAccountFlags({ rpc: rpc({ other_account_auto: false, security: "x" }) }, "n")).body, { other_account_auto: false });
  assertEquals((await handleAccountFlags({ rpc: rpc({ other_account_auto: false }) }, "n")).body, { other_account_auto: false }, "不是帳號主人的節點後台不帶這一項，也不補起始值");
  assertEquals(await keepPhotoLocation({ rpc: rpc({ security: { keep_photo_location: true } }) }, "n"), true);
  for (const data of [{ security: {} }, { security: { keep_photo_location: false } }, { error: "forbidden" }, null]) {
    assertEquals(await keepPhotoLocation({ rpc: rpc(data) }, "n"), false, JSON.stringify(data));
  }
  assertEquals(await keepPhotoLocation({ rpc: () => Promise.resolve({ data: null, error: { message: "down" } }) }, "n"), false);
});

function fake(keep: unknown, flagsError: unknown = null) {
  const stored = bytesOf(PILLOW_GPS_WEBP);
  const rpcs: [string, Record<string, unknown>][] = [];
  const writes: Uint8Array[] = [];
  const storage: StorageDeps = {
    signUpload: () => Promise.resolve("https://s.example/up"),
    info: () => Promise.resolve({ size: stored.length, mime: "image/webp" }),
    signDownload: () => Promise.resolve("https://s.example/dl"),
    remove: () => Promise.resolve(true),
    read: () => Promise.resolve(stored),
    write: (_p, b) => { writes.push(b); return Promise.resolve(true); },
  };
  const deps: AttachDeps = {
    storage,
    rpc: (fn, args) => {
      rpcs.push([fn, args]);
      if (fn === "asn_relay_account_flags") return Promise.resolve({ data: flagsError ? null : { other_account_auto: true, security: keep }, error: flagsError });
      if (args.p_bytes === null) return Promise.resolve({ data: { status: "pending", path: "n/p.webp" }, error: null });
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
  return { deps, rpcs, writes, stored };
}

const commit = (deps: AttachDeps) => handleAttachAction(deps, { id: "N" }, "attach_commit", { id: ID });
const commitArgs = (rpcs: [string, Record<string, unknown>][]) => rpcs.filter(([fn, a]) => fn === "asn_relay_attach_commit" && a.p_bytes !== null).map(([, a]) => a);

Deno.test("#5998 收圖（真的帶拍攝地點的 webp）：開關開著照收、不改檔；問的是上傳那台的帳號設定", async () => {
  const f = fake({ keep_photo_location: true });
  assertEquals(webpMetaChunks(f.stored), ["EXIF"]);
  assertEquals((await commit(f.deps)).status, 200);
  assertEquals(f.writes, []);
  assertEquals(commitArgs(f.rpcs), [{ p_node: "N", p_id: ID, p_bytes: f.stored.length, p_mime: "image/webp" }]);
  assertEquals(f.rpcs.filter(([fn]) => fn === "asn_relay_account_flags").map(([, a]) => a), [{ p_node: "N" }]);
});

Deno.test("#5998 收圖（真的帶拍攝地點的 webp）：開關關著、讀不到、資料庫出錯，一律清掉拍攝資訊再收", async () => {
  for (const f of [fake({ keep_photo_location: false }), fake({}), fake("x"), fake(null, { message: "down" })]) {
    assertEquals((await commit(f.deps)).status, 200);
    assertEquals(f.writes.length, 1);
    assertEquals(webpMetaChunks(f.writes[0]), []);
    assertEquals(commitArgs(f.rpcs)[0].p_stored_bytes, f.writes[0].length);
  }
});
