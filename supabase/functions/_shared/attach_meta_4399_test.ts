import { assert, assertEquals } from "jsr:@std/assert@1";
import { type AttachDeps, checkAttachInit, checkThumb, handleAttachAction, type StorageDeps, webpMetaChunks } from "./attachments.ts";

const PLAIN = "UklGRjgAAABXRUJQVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAA==";
const EXIF_GPS =
  "UklGRugAAABXRUJQVlA4WAoAAAAIAAAADwAADwAAVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAEVYSUaWAAAATU0AKgAAAAgAAgEPAAIAAAAJAAAAJoglAAQAAAABAAAAMAAAAABBU04tdGVzdAAAAAQAAQACAAAAAk4AAAAAAgAFAAAAAwAAAGYAAwACAAAAAkUAAAAABAAFAAAAAwAAAH4AAAAAAAAAGQAAAAEAAAACAAAAAQAAAAAAAAABAAAAeQAAAAEAAAAhAAAAAQAAAAAAAAAB";
const XMP_GPS =
  "UklGRkQBAABXRUJQVlA4WAoAAAAEAAAADwAADwAAVlA4ICwAAADwAQCdASoQABAAAoBCJaACdLoB+AAF9AAA/ccf+QXq3zbdv/iGej1LgAAAAFhNUCDxAAAAPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyI+PHJkZjpSREYgeG1sbnM6cmRmPSJodHRwOi8vd3d3LnczLm9yZy8xOTk5LzAyLzIyLXJkZi1zeW50YXgtbnMjIj48cmRmOkRlc2NyaXB0aW9uIHhtbG5zOmV4aWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vZXhpZi8xLjAvIiBleGlmOkdQU0xhdGl0dWRlPSIyNSwyLjBOIiBleGlmOkdQU0xvbmdpdHVkZT0iMTIxLDMzLjBFIi8+PC9yZGY6UkRGPjwveDp4bXBtZXRhPgA=";
const REPO_WEBP = ["app/ui/img/bg-app.webp", "app/ui/img/bg-chat.webp", "site_official/public/img/shot-group.webp"];

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const ID = "00000000-0000-0000-0000-000000000042";
const MAX = 5 * 1024 * 1024;

function fake(stored: Uint8Array | null, info: { size: number; mime: string } | null = { size: stored?.length ?? 1, mime: "image/webp" }) {
  const rpcs: Record<string, unknown>[] = [];
  const removed: string[][] = [];
  const reads: string[] = [];
  const storage: StorageDeps = {
    signUpload: () => Promise.resolve("https://s.example/up"),
    info: () => Promise.resolve(info),
    signDownload: () => Promise.resolve("https://s.example/dl"),
    remove: (paths) => { removed.push(paths); return Promise.resolve(true); },
    read: (path) => { reads.push(path); return Promise.resolve(stored); },
  };
  const deps: AttachDeps = {
    storage,
    rpc: (_fn, args) => {
      rpcs.push(args);
      return Promise.resolve({ data: args.p_bytes === null ? { status: "pending", path: "n/p.webp" } : { ok: true }, error: null });
    },
  };
  return { deps, rpcs, removed, reads };
}

const commit = (deps: AttachDeps) => handleAttachAction(deps, { id: "N" }, "attach_commit", { id: ID });

Deno.test("#4399 webpMetaChunks：真的編碼器輸出，有 EXIF 或 XMP 就找得到，沒有就是空的", async () => {
  assertEquals(webpMetaChunks(bytesOf(PLAIN)), []);
  assertEquals(webpMetaChunks(bytesOf(EXIF_GPS)), ["EXIF"]);
  assertEquals(webpMetaChunks(bytesOf(XMP_GPS)), ["XMP "]);
  for (const p of REPO_WEBP) assertEquals(webpMetaChunks(await Deno.readFile(new URL(`../../../${p}`, import.meta.url))), [], p);
  const lower = bytesOf(EXIF_GPS);
  const at = lower.findIndex((_, i) => String.fromCharCode(...lower.subarray(i, i + 4)) === "EXIF");
  lower.set([0x65, 0x78, 0x69, 0x66], at);
  assertEquals(webpMetaChunks(lower), ["EXIF"]);
  assertEquals(webpMetaChunks(bytesOf(PLAIN).subarray(0, 20)), []);
});

Deno.test("#4399 attach_commit：存下的照片帶拍攝資訊就刪檔、回 has_metadata，不改成 ready", async () => {
  for (const b64 of [EXIF_GPS, XMP_GPS]) {
    const f = fake(bytesOf(b64));
    const r = await commit(f.deps);
    assertEquals([r.status, r.body.error], [400, "has_metadata"]);
    assertEquals(f.removed, [["n/p.webp"]]);
    assertEquals(f.reads, ["n/p.webp"]);
    assertEquals(f.rpcs.filter((a) => a.p_bytes !== null).length, 0);
  }
});

Deno.test("#4399 attach_commit：乾淨的照片照常 ready；讀不到檔不放行；檔案與超大檔不讀", async () => {
  const ok = fake(bytesOf(PLAIN));
  assertEquals((await commit(ok.deps)).status, 200);
  assertEquals(ok.removed, []);
  assertEquals(ok.rpcs.at(-1)?.p_mime, "image/webp");

  const gone = fake(null, { size: 64, mime: "image/webp" });
  const r = await commit(gone.deps);
  assertEquals([r.status, r.body.error], [500, "storage_unavailable"]);
  assertEquals(gone.removed, []);
  assertEquals(gone.rpcs.filter((a) => a.p_bytes !== null).length, 0);

  const pdf = fake(bytesOf(EXIF_GPS), { size: 300, mime: "application/pdf" });
  await commit(pdf.deps);
  assertEquals(pdf.reads, []);
  const huge = fake(bytesOf(EXIF_GPS), { size: MAX + 1, mime: "image/webp" });
  await commit(huge.deps);
  assertEquals(huge.reads, []);
});

Deno.test("#4399 縮圖：帶 EXIF 或 XMP 的縮圖在 attach_init 就擋下", async () => {
  assertEquals(checkThumb(`data:image/webp;base64,${PLAIN}`).ok, true);
  for (const b64 of [EXIF_GPS, XMP_GPS]) {
    assertEquals(checkThumb(`data:image/webp;base64,${b64}`), { ok: false });
    const init = checkAttachInit({ kind: "image", mime: "image/webp", name: "a.webp", bytes: 10, thumb: `data:image/webp;base64,${b64}` });
    assert(!init.ok && init.error === "bad_thumb");
  }
});
