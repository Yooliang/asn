import { assertEquals } from "jsr:@std/assert@1";
import { clientIp } from "./client_ip.ts";

const headers = (o: Record<string, string>) => new Headers(o);
const KEY = "k".repeat(32);

Deno.test("沒有轉發金鑰時取閘道填的位址第一段", () => {
  assertEquals(clientIp(headers({ "x-forwarded-for": "203.0.113.5,203.0.113.5, 13.248.0.1" }), undefined), "203.0.113.5");
  assertEquals(clientIp(headers({ "x-forwarded-for": "203.0.113.5" }), KEY), "203.0.113.5");
});

Deno.test("轉發金鑰相符時取轉發帶入的連線來源", () => {
  const h = headers({ "x-forwarded-for": "2a06:98c0:3600::103, 3.2.0.1", "x-asn-proxy-key": KEY, "x-asn-client-ip": "203.0.113.5" });
  assertEquals(clientIp(h, KEY), "203.0.113.5");
});

Deno.test("轉發金鑰不符或後台沒設時取閘道填的位址", () => {
  const base = { "x-forwarded-for": "203.0.113.9", "x-asn-client-ip": "203.0.113.5" };
  assertEquals(clientIp(headers({ ...base, "x-asn-proxy-key": "x".repeat(32) }), KEY), "203.0.113.9");
  assertEquals(clientIp(headers({ ...base, "x-asn-proxy-key": KEY }), undefined), "203.0.113.9");
  assertEquals(clientIp(headers({ ...base, "x-asn-proxy-key": "short" }), KEY), "203.0.113.9");
});

Deno.test("帶入的位址格式不對時退回閘道填的位址", () => {
  const h = headers({ "x-forwarded-for": "203.0.113.9", "x-asn-proxy-key": KEY, "x-asn-client-ip": "not-an-ip" });
  assertEquals(clientIp(h, KEY), "203.0.113.9");
});

Deno.test("沒有位址或格式不對回 unknown", () => {
  assertEquals(clientIp(headers({}), KEY), "unknown");
  assertEquals(clientIp(headers({ "x-forwarded-for": "not-an-ip" }), KEY), "unknown");
});

Deno.test("限流把同一網段的 IPv6 算成同一來源", () => {
  const key = (v: string) => clientIp(headers({ "x-forwarded-for": v }), undefined);
  assertEquals(key("2001:db8:0:1:aaaa:bbbb:cccc:dddd"), "2001:db8:0:1::/64");
  assertEquals(key("2001:db8:0:1::1"), key("2001:db8:0:1:ffff:ffff:ffff:ffff"));
  assertEquals(key("2001:db8:0:2::1") === key("2001:db8:0:1::1"), false);
  assertEquals(key("2001:0db8:0000:0001:0000:0000:0000:0001"), key("2001:db8:0:1::1"));
  assertEquals(key("2001:DB8:0:1::A"), key("2001:db8:0:1::a"));
});

Deno.test("IPv6 縮寫的各種位置都展開正確", () => {
  const key = (v: string) => clientIp(headers({ "x-forwarded-for": v }), undefined);
  assertEquals(key("::"), "0:0:0:0::/64");
  assertEquals(key("::1"), "0:0:0:0::/64");
  assertEquals(key("2001:db8::"), "2001:db8:0:0::/64");
  assertEquals(key("2001:db8::5:6:7"), "2001:db8:0:0::/64");
  assertEquals(key("1:2:3:4::8"), "1:2:3:4::/64");
  assertEquals(key("1::5:6:7:8"), "1:0:0:0::/64");
});

Deno.test("IPv4 不變、IPv4 對應位址轉成 IPv4 形式", () => {
  const key = (v: string) => clientIp(headers({ "x-forwarded-for": v }), undefined);
  assertEquals(key("203.0.113.5"), "203.0.113.5");
  assertEquals(key("::ffff:203.0.113.5"), "203.0.113.5");
  assertEquals(key("::ffff:cb00:7105"), "203.0.113.5");
});

Deno.test("轉發帶入的 IPv6 也照網段取同一個來源", () => {
  const carried = (v: string) => clientIp(headers({ "x-forwarded-for": "203.0.113.9", "x-asn-proxy-key": KEY, "x-asn-client-ip": v }), KEY);
  assertEquals(carried("2001:db8:0:1::7"), "2001:db8:0:1::/64");
  assertEquals(carried("2001:db8:0:1::7"), carried("2001:db8:0:1:1:2:3:4"));
  assertEquals(carried("::ffff:203.0.113.5"), "203.0.113.5");
});

Deno.test("IPv6 格式不對回 unknown", () => {
  const key = (v: string) => clientIp(headers({ "x-forwarded-for": v }), undefined);
  for (const bad of [":::", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1::2::3", "12345::1", "g::1", "1:2:3:4:5:6:7::8", "::ffff:300.1.1.1", "1.2.3.4::", "1:2:3:1.2.3.4::", "1.2.3.4::5"]) {
    assertEquals(key(bad), "unknown");
  }
});
