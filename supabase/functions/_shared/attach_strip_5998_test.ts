import { assert, assertEquals } from "jsr:@std/assert@1";
import { type AttachDeps, checkThumb, handleAttachAction, isWebpBytes, type StorageDeps, stripWebpMeta, webpMetaChunks } from "./attachments.ts";

const PLAIN = "UklGRjgAAABXRUJQVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAA==";
const EXIF_GPS =
  "UklGRugAAABXRUJQVlA4WAoAAAAIAAAADwAADwAAVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAEVYSUaWAAAATU0AKgAAAAgAAgEPAAIAAAAJAAAAJoglAAQAAAABAAAAMAAAAABBU04tdGVzdAAAAAQAAQACAAAAAk4AAAAAAgAFAAAAAwAAAGYAAwACAAAAAkUAAAAABAAFAAAAAwAAAH4AAAAAAAAAGQAAAAEAAAACAAAAAQAAAAAAAAABAAAAeQAAAAEAAAAhAAAAAQAAAAAAAAAB";
const XMP_GPS =
  "UklGRkQBAABXRUJQVlA4WAoAAAAEAAAADwAADwAAVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAFhNUCDxAAAAPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyI+PHJkZjpSREYgeG1sbnM6cmRmPSJodHRwOi8vd3d3LnczLm9yZy8xOTk5LzAyLzIyLXJkZi1zeW50YXgtbnMjIj48cmRmOkRlc2NyaXB0aW9uIHhtbG5zOmV4aWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vZXhpZi8xLjAvIiBleGlmOkdQU0xhdGl0dWRlPSIyNSwyLjBOIiBleGlmOkdQU0xvbmdpdHVkZT0iMTIxLDMzLjBFIi8+PC9yZGY6UkRGPjwveDp4bXBtZXRhPgA=";
const BOTH =
  "UklGRuIBAABXRUJQVlA4WAoAAAAMAAAADwAADwAAVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAEVYSUaWAAAATU0AKgAAAAgAAgEPAAIAAAAJAAAAJoglAAQAAAABAAAAMAAAAABBU04tdGVzdAAAAAQAAQACAAAAAk4AAAAAAgAFAAAAAwAAAGYAAwACAAAAAkUAAAAABAAFAAAAAwAAAH4AAAAAAAAAGQAAAAEAAAACAAAAAQAAAAAAAAABAAAAeQAAAAEAAAAhAAAAAQAAAAAAAAABWE1QIPEAAAA8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIj48cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPjxyZGY6RGVzY3JpcHRpb24geG1sbnM6ZXhpZj0iaHR0cDovL25zLmFkb2JlLmNvbS9leGlmLzEuMC8iIGV4aWY6R1BTTGF0aXR1ZGU9IjI1LDIuME4iIGV4aWY6R1BTTG9uZ2l0dWRlPSIxMjEsMzMuMEUiLz48L3JkZjpSREY+PC94OnhtcG1ldGE+AA==";

const ID = "00000000-0000-0000-0000-000000005998";
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const riffSize = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset).getUint32(4, true);

function chunksOf(b: Uint8Array): [string, Uint8Array][] {
  const out: [string, Uint8Array][] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const size = new DataView(b.buffer, b.byteOffset).getUint32(i + 4, true);
    const end = Math.min(b.length, i + 8 + size + (size % 2));
    out.push([String.fromCharCode(...b.subarray(i, i + 4)), b.subarray(i, end)]);
    i = end;
  }
  return out;
}

function fake(stored: Uint8Array, opts: { writeOk?: boolean } = {}) {
  const rpcs: [string, Record<string, unknown>][] = [];
  const removed: string[][] = [];
  const writes: [string, Uint8Array][] = [];
  const storage: StorageDeps = {
    signUpload: () => Promise.resolve("https://s.example/up"),
    info: () => Promise.resolve({ size: stored.length, mime: "image/webp" }),
    signDownload: () => Promise.resolve("https://s.example/dl"),
    remove: (paths) => { removed.push(paths); return Promise.resolve(true); },
    read: () => Promise.resolve(stored),
    write: (path, bytes) => { writes.push([path, bytes]); return Promise.resolve(opts.writeOk !== false); },
  };
  const deps: AttachDeps = {
    storage,
    rpc: (fn, args) => {
      rpcs.push([fn, args]);
      if (fn === "asn_relay_attach_init") return Promise.resolve({ data: { id: ID, path: "n/p.webp", expires_at: "2027-01-01T00:00:00Z" }, error: null });
      if (args.p_bytes === null) return Promise.resolve({ data: { status: "pending", path: "n/p.webp" }, error: null });
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
  return { deps, rpcs, removed, writes };
}

const commit = (deps: AttachDeps) => handleAttachAction(deps, { id: "N" }, "attach_commit", { id: ID });
const commitArgs = (rpcs: [string, Record<string, unknown>][]) =>
  rpcs.filter(([fn, a]) => fn === "asn_relay_attach_commit" && a.p_bytes !== null).map(([, a]) => a);

Deno.test("#5998 清掉拍攝資訊：EXIF、XMP 區塊都拿掉，影像區塊一個位元組都不變，檔頭長度與旗標跟著改", () => {
  for (const b64 of [EXIF_GPS, XMP_GPS, BOTH]) {
    const before = bytesOf(b64);
    const after = stripWebpMeta(before);
    assert(isWebpBytes(after), b64.slice(0, 16));
    assertEquals(webpMetaChunks(after), []);
    assertEquals(riffSize(after), after.length - 8);
    const kept = chunksOf(before).filter(([id]) => id !== "EXIF" && id !== "XMP ");
    assertEquals(chunksOf(after).map(([id]) => id), kept.map(([id]) => id));
    assertEquals(chunksOf(after).find(([id]) => id === "VP8 ")?.[1], chunksOf(before).find(([id]) => id === "VP8 ")?.[1]);
    assertEquals(chunksOf(after).find(([id]) => id === "VP8X")![1][8] & 0x0c, 0);
    assert(after.length < before.length);
  }
});

Deno.test("#5998 清掉拍攝資訊：沒有拍攝資訊的照片原樣不動，VP8X 其他旗標保留", () => {
  assertEquals(stripWebpMeta(bytesOf(PLAIN)), bytesOf(PLAIN));
  const b = bytesOf(EXIF_GPS);
  const at = chunksOf(b).findIndex(([id]) => id === "VP8X");
  const off = 12 + chunksOf(b).slice(0, at).reduce((n, [, c]) => n + c.length, 0);
  b[off + 8] = 0x28;
  assertEquals(chunksOf(stripWebpMeta(b)).find(([id]) => id === "VP8X")![1][8], 0x20);
});

Deno.test("#5998 attach_commit：帶拍攝資訊的照片照收，存回清掉後的檔，申報大小用原檔比、另外記下存檔大小", async () => {
  for (const b64 of [EXIF_GPS, XMP_GPS, BOTH]) {
    const f = fake(bytesOf(b64));
    const r = await commit(f.deps);
    assertEquals([r.status, r.body], [200, { ok: true, id: ID }]);
    assertEquals(f.writes.length, 1);
    const [path, saved] = f.writes[0];
    assertEquals(path, "n/p.webp");
    assertEquals(saved, stripWebpMeta(bytesOf(b64)));
    assertEquals(webpMetaChunks(saved), []);
    assertEquals(f.removed, []);
    assertEquals(f.rpcs.filter(([fn]) => fn === "asn_relay_attach_reject").length, 0);
    assertEquals(commitArgs(f.rpcs), [{ p_node: "N", p_id: ID, p_bytes: bytesOf(b64).length, p_mime: "image/webp", p_stored_bytes: saved.length }]);
  }
});

Deno.test("#5998 attach_commit：存回失敗不放行、不刪檔，回 storage_unavailable 可以直接重試；乾淨的照片不重寫", async () => {
  const fail = fake(bytesOf(EXIF_GPS), { writeOk: false });
  const r = await commit(fail.deps);
  assertEquals([r.status, r.body.error], [500, "storage_unavailable"]);
  assertEquals(fail.removed, []);
  assertEquals(commitArgs(fail.rpcs), []);
  const plain = fake(bytesOf(PLAIN));
  assertEquals((await commit(plain.deps)).status, 200);
  assertEquals(plain.writes, []);
  assertEquals(commitArgs(plain.rpcs).map((a) => "p_stored_bytes" in a), [false]);
});

Deno.test("#5998 縮圖：帶拍攝資訊的縮圖照收，存下的是清掉後的縮圖", async () => {
  for (const b64 of [EXIF_GPS, XMP_GPS, BOTH]) {
    const t = checkThumb(`data:image/webp;base64,${b64}`);
    assert(t.ok && t.thumb !== null);
    const saved = bytesOf(t.thumb.slice("data:image/webp;base64,".length));
    assertEquals(saved, stripWebpMeta(bytesOf(b64)));
    const f = fake(bytesOf(PLAIN));
    const r = await handleAttachAction(f.deps, { id: "N" }, "attach_init", { kind: "image", mime: "image/webp", name: "a.webp", bytes: 10, thumb: `data:image/webp;base64,${b64}` });
    assertEquals(r.status, 200);
    assertEquals(f.rpcs.find(([fn]) => fn === "asn_relay_attach_init")?.[1].p_thumb, t.thumb);
  }
  assertEquals(checkThumb(`data:image/webp;base64,${PLAIN}`), { ok: true, thumb: `data:image/webp;base64,${PLAIN}` });
});
