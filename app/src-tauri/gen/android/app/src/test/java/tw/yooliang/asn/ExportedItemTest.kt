package tw.yooliang.asn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ExportedItemTest {
  private val good = "content://media/external/downloads/1000012345"

  // ---------- isItemUri：外殼這一份的格式檢查（Rust 端 is_download_uri 是同一條規則的另一份） ----------

  @Test fun validItemUrisAccepted() {
    for (u in listOf(good, ExportedItem.PREFIX + "0", ExportedItem.PREFIX + "7", ExportedItem.PREFIX + Long.MAX_VALUE, ExportedItem.PREFIX + "9".repeat(20))) {
      assertTrue(u, ExportedItem.isItemUri(u))
    }
  }

  @Test fun prefixMatchesTheRustSide() {
    assertEquals("content://media/external/downloads/", ExportedItem.PREFIX)
    assertEquals(20, ExportedItem.MAX_DIGITS)
  }

  @Test fun extraCharactersRejected() {
    val bad = listOf(
      "$good ", " $good", "$good\n", "$good\r\n", "$good\u0000", "$good/", "$good/1", "$good?id=1", "$good#top",
      ExportedItem.PREFIX + "12a4", ExportedItem.PREFIX + "-5", ExportedItem.PREFIX + "+5", ExportedItem.PREFIX + "1.5", ExportedItem.PREFIX + "0x10",
      ExportedItem.PREFIX + "１２３", ExportedItem.PREFIX + "١٢٣", ExportedItem.PREFIX + "12" + 0x200b.toChar() + "3",
      good.uppercase(),
    )
    for (u in bad) assertFalse(u, ExportedItem.isItemUri(u))
  }

  @Test fun pathTraversalAndEncodedFormsRejected() {
    val bad = listOf(
      ExportedItem.PREFIX + "../1", ExportedItem.PREFIX + "1/../2", ExportedItem.PREFIX + "..%2f1", ExportedItem.PREFIX + "%2e%2e", ExportedItem.PREFIX + "%31",
      "content://media/external/downloads/../../../etc/passwd", "content://media/external/downloads/..\\1", "content://media/external/downloads/./1",
    )
    for (u in bad) assertFalse(u, ExportedItem.isItemUri(u))
  }

  @Test fun otherAuthoritiesAndListsRejected() {
    val bad = listOf(
      "content://media/external_primary/downloads/1", "content://media/external/images/media/1", "content://media/external/file/1",
      "content://media/internal/downloads/1", "content://downloads/all_downloads/1", "content://downloads/my_downloads/1",
      "content://com.android.providers.downloads.documents/document/1", "content://other.app.provider/external/downloads/1",
      "content://media/external/downloads", "content://media/external/downloads/", "content:/media/external/downloads/1",
      "file:///sdcard/Download/ASN/a.pdf", "https://media/external/downloads/1", "media/external/downloads/1",
      "/storage/emulated/0/Download/ASN/a.pdf", "1", "",
    )
    for (u in bad) assertFalse(u, ExportedItem.isItemUri(u))
  }

  @Test fun tooLongRejected() {
    assertFalse(ExportedItem.isItemUri(ExportedItem.PREFIX + "1".repeat(21)))
    assertFalse(ExportedItem.isItemUri(ExportedItem.PREFIX + "1".repeat(100_000)))
    assertFalse(ExportedItem.isItemUri("a".repeat(1_000_000)))
  }

  // ---------- stillThere：回報與輸入同順序，出錯一律 unknown，絕不當成 gone ----------

  private fun item(n: Int) = ExportedItem.PREFIX + n

  @Test fun answersFollowTheProbeAndKeepOrder() {
    val answers = mapOf(item(1) to ExportedItem.HERE, item(2) to ExportedItem.GONE, item(3) to ExportedItem.HERE)
    val out = ExportedItem.stillThere(listOf(item(2), item(1), item(3), item(2))) { answers.getValue(it) }
    assertEquals(listOf("gone", "here", "here", "gone"), out)
  }

  @Test fun probeExceptionIsUnknownNeverGone() {
    val out = ExportedItem.stillThere(listOf(item(1), item(2), item(3))) { u ->
      when (u) {
        item(1) -> throw SecurityException("沒有權限")
        item(2) -> throw IllegalStateException("系統忙")
        else -> ExportedItem.HERE
      }
    }
    assertEquals(listOf("unknown", "unknown", "here"), out)
  }

  @Test fun unexpectedProbeAnswerIsUnknown() {
    val out = ExportedItem.stillThere(listOf(item(1), item(2), item(3))) { u ->
      when (u) {
        item(1) -> ""
        item(2) -> "missing"
        else -> ExportedItem.UNKNOWN
      }
    }
    assertEquals(listOf("unknown", "unknown", "unknown"), out)
  }

  @Test fun badFormatIsUnknownAndNeverProbed() {
    val asked = mutableListOf<String>()
    val badOnes = listOf("file:///etc/passwd", "$good/../1", "", "content://media/external/downloads/abc", "content://other/external/downloads/1")
    val out = ExportedItem.stillThere(badOnes + item(9)) { u -> asked.add(u); ExportedItem.GONE }
    assertEquals(List(badOnes.size) { "unknown" } + "gone", out)
    assertEquals("格式不對的一個都不能拿去查", listOf(item(9)), asked)
  }

  @Test fun moreThanFiftyOnlyFirstFiftyAreProbed() {
    val uris = (1..120).map { item(it) }
    val asked = mutableListOf<String>()
    val out = ExportedItem.stillThere(uris) { u -> asked.add(u); ExportedItem.GONE }
    assertEquals(120, out.size)
    assertEquals(List(50) { "gone" } + List(70) { "unknown" }, out)
    assertEquals(uris.take(50), asked)
  }

  @Test fun exactlyFiftyAllProbed() {
    val out = ExportedItem.stillThere((1..50).map { item(it) }) { ExportedItem.HERE }
    assertEquals(List(50) { "here" }, out)
  }

  @Test fun emptyInputGivesEmptyReport() {
    assertEquals(emptyList<String>(), ExportedItem.stillThere(emptyList()) { ExportedItem.HERE })
    assertEquals("[]", ExportedItem.stillThereJson(emptyList()) { ExportedItem.HERE })
  }

  @Test fun reportJsonHasUriAndStateInInputOrder() {
    val json = ExportedItem.stillThereJson(listOf(item(2), "bad\"uri", item(1))) { if (it == item(1)) ExportedItem.GONE else ExportedItem.HERE }
    assertEquals(
      "[{\"uri\":\"${item(2)}\",\"state\":\"here\"},{\"uri\":\"bad\\\"uri\",\"state\":\"unknown\"},{\"uri\":\"${item(1)}\",\"state\":\"gone\"}]",
      json,
    )
  }

  // ---------- 匯出成功的回報與給人看的位置 ----------

  @Test fun exportResultJsonCarriesLabelAndUri() {
    assertEquals("{\"label\":\"下載/ASN/報告.pdf\",\"uri\":\"$good\"}", ExportedItem.exportResultJson("下載/ASN/報告.pdf", good))
  }

  @Test fun exportResultJsonEscapesAwkwardFileNames() {
    val label = "下載/ASN/a\"b\\c\nd\te" + 0x2028.toChar() + "f.pdf"
    assertEquals("{\"label\":\"下載/ASN/a\\\"b\\\\c\\nd\\te\\u2028f.pdf\",\"uri\":\"$good\"}", ExportedItem.exportResultJson(label, good))
  }

  @Test fun shownLocationUsesTheNameTheSystemActuallyStored() {
    assertEquals("下載/ASN/報告 (1).pdf", ExportedItem.shownLocation("報告 (1).pdf", "報告.pdf"))
  }

  @Test fun shownLocationFallsBackToOriginalNameWhenLookupFails() {
    assertEquals("下載/ASN/報告.pdf", ExportedItem.shownLocation(null, "報告.pdf"))
    assertEquals("下載/ASN/報告.pdf", ExportedItem.shownLocation("", "報告.pdf"))
    assertEquals("下載/ASN/報告.pdf", ExportedItem.shownLocation("   ", "報告.pdf"))
  }

  @Test fun jsonQuoteEscapesControlCharacters() {
    assertEquals("\"a\\u0001b\\u001fc\"", ExportedItem.jsonQuote("a" + 1.toChar() + "b" + 31.toChar() + "c"))
    assertEquals("\"\"", ExportedItem.jsonQuote(""))
    assertEquals("\"中文\"", ExportedItem.jsonQuote("中文"))
  }

  // ---------- 失敗的回報（#2751）：回 {"error","detail"}，不回空字串；原文拿掉路徑與檔名 ----------

  @Test fun failureJsonCarriesCodeAndDetail() {
    assertEquals("{\"error\":\"old_android\",\"detail\":\"SDK 28\"}", ExportedItem.failureJson(ExportedItem.OLD_ANDROID, "SDK 28"))
    assertEquals("{\"error\":\"source_missing\",\"detail\":\"\"}", ExportedItem.failureJson(ExportedItem.SOURCE_MISSING))
    assertEquals("{\"error\":\"failed\",\"detail\":\"a\\\"b\"}", ExportedItem.failureJson(ExportedItem.FAILED, "a\"b"))
  }

  @Test fun failureCodesAreTheAgreedShortWords() {
    // 要和前端 mobile-saved.mjs 的 BRIDGE_FAIL_CODES 一模一樣（app/test/ui/bridge-silent-catch-2751.test.mjs 逐個對照）
    assertEquals(
      listOf("old_android", "source_missing", "source_changed", "not_created", "no_output", "not_published", "no_space", "denied", "no_app", "bad_input", "failed"),
      listOf(
        ExportedItem.OLD_ANDROID, ExportedItem.SOURCE_MISSING, ExportedItem.SOURCE_CHANGED, ExportedItem.NOT_CREATED, ExportedItem.NO_OUTPUT,
        ExportedItem.NOT_PUBLISHED, ExportedItem.NO_SPACE, ExportedItem.DENIED, ExportedItem.NO_APP, ExportedItem.BAD_INPUT, ExportedItem.FAILED,
      ),
    )
  }

  @Test fun openOkReportIsNotAFailure() {
    assertEquals("{\"ok\":true}", ExportedItem.OK_JSON)
    assertFalse(ExportedItem.OK_JSON.contains("error"))
  }

  @Test fun codeOfTellsFullSpaceAndRefusalApart() {
    assertEquals(ExportedItem.NO_SPACE, ExportedItem.codeOf(java.io.IOException("write failed: ENOSPC (No space left on device)")))
    assertEquals(ExportedItem.NO_SPACE, ExportedItem.codeOf(RuntimeException("包了一層", java.io.IOException("write failed: ENOSPC (No space left on device)"))))
    assertEquals(ExportedItem.DENIED, ExportedItem.codeOf(SecurityException("Permission Denial")))
    assertEquals(ExportedItem.FAILED, ExportedItem.codeOf(java.io.IOException("open failed: EACCES (Permission denied)")))
    assertEquals(ExportedItem.FAILED, ExportedItem.codeOf(IllegalStateException()))
  }

  @Test fun safeDetailKeepsClassAndMessageWhenThereIsNoPath() {
    assertEquals("IOException: write failed: ENOSPC (No space left on device)", ExportedItem.safeDetail(java.io.IOException("write failed: ENOSPC (No space left on device)")))
    assertEquals("IllegalStateException", ExportedItem.safeDetail(IllegalStateException()))
    assertEquals("IllegalStateException", ExportedItem.safeDetail(IllegalStateException("   ")))
    assertEquals("IOException: Download/ASN not allowed", ExportedItem.safeDetail(java.io.IOException("Download/ASN not allowed")))
  }

  @Test fun safeDetailDropsFilePathsAndFileNamesButKeepsTheErrnoName() {
    val msg = "/storage/emulated/0/Download/ASN/十二月 電費單.pdf: open failed: EACCES (Permission denied)"
    val out = ExportedItem.safeDetail(java.io.FileNotFoundException(msg))
    assertEquals("FileNotFoundException: ${ExportedItem.HIDDEN} EACCES", out)
    for (leak in listOf("storage", "emulated", "十二月", "電費單", "pdf")) assertFalse("$leak 不能留在 log 裡", out.contains(leak))
  }

  @Test fun safeDetailDropsPathsInTheMiddleOfAMessage() {
    val out = ExportedItem.safeDetail(java.io.IOException("copy to '/data/user/0/tw.yooliang.asn/files/.irori-asn/received/報告 (1).pdf' failed: ENOSPC"))
    assertEquals("IOException: copy to '${ExportedItem.HIDDEN} ENOSPC", out)
    assertFalse(out.contains("報告"))
    assertFalse(out.contains("irori"))
  }

  @Test fun safeDetailDropsSystemItemUris() {
    val out = ExportedItem.safeDetail(java.io.FileNotFoundException("No content provider: content://media/external/downloads/1000012345"))
    assertEquals("FileNotFoundException: No content provider: ${ExportedItem.HIDDEN}", out)
    assertFalse(out.contains("1000012345"))
  }

  @Test fun safeDetailDropsTheNamesTheCallerHides() {
    // 檔名不帶斜線也要拿掉（原路徑、解開後的路徑、檔名都由呼叫端交進來）
    val out = ExportedItem.safeDetail(IllegalArgumentException("Unsupported name 十二月電費單.pdf in 十二月電費單.pdf"), listOf("十二月電費單.pdf", "x"))
    assertEquals("IllegalArgumentException: Unsupported name ${ExportedItem.HIDDEN} in ${ExportedItem.HIDDEN}", out)
  }

  @Test fun safeDetailIsLimitedAndOneLine() {
    val out = ExportedItem.safeDetail(IllegalStateException("a\n b\t" + "z".repeat(1000)))
    assertTrue(out.length <= ExportedItem.DETAIL_MAX)
    assertFalse(out.contains("\n") || out.contains("\t"))
    assertTrue(out.startsWith("IllegalStateException: a b z"))
  }

  @Test fun firstPathStartFindsRealPathsAndNotRelativeFragments() {
    assertEquals(0, ExportedItem.firstPathStart("/data/x"))
    assertEquals(6, ExportedItem.firstPathStart("open: /data/x"))
    assertEquals(6, ExportedItem.firstPathStart("open (/data/x)"))
    assertEquals(4, ExportedItem.firstPathStart("ab: content://media/x"))
    assertEquals(-1, ExportedItem.firstPathStart("Download/ASN not allowed"))
    assertEquals(-1, ExportedItem.firstPathStart("write failed: ENOSPC (No space left on device)"))
  }

  // ---------- stillThere：probe 丟例外仍是 unknown，但每個例外都交給 onError（不是悄悄吞掉） ----------

  @Test fun probeExceptionsAreReportedToOnError() {
    val seen = mutableListOf<String>()
    val out = ExportedItem.stillThere(listOf(item(1), item(2), item(3)), { e -> seen.add(e.javaClass.simpleName + ":" + e.message) }) { u ->
      when (u) {
        item(1) -> throw SecurityException("沒有權限")
        item(2) -> throw IllegalStateException("系統忙")
        else -> ExportedItem.HERE
      }
    }
    assertEquals(listOf("unknown", "unknown", "here"), out)
    assertEquals(listOf("SecurityException:沒有權限", "IllegalStateException:系統忙"), seen)
  }

  @Test fun onErrorIsNotCalledWhenNothingFails() {
    var calls = 0
    val out = ExportedItem.stillThere(listOf(item(1), "bad", item(2)), { calls += 1 }) { ExportedItem.GONE }
    assertEquals(listOf("gone", "unknown", "gone"), out)
    assertEquals("格式不對的不會去查，所以也不會有例外", 0, calls)
  }
}
