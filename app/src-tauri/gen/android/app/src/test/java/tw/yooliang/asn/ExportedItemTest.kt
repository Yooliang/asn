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
}
