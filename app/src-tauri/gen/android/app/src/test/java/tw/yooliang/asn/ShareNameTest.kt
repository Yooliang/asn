package tw.yooliang.asn

import org.junit.Assert.assertEquals
import org.junit.Test

class ShareNameTest {
  @Test fun plainNamesKept() {
    assertEquals("a.webp", ShareName.safe("a.webp"))
    assertEquals("照片 1.png", ShareName.safe("照片 1.png"))
  }

  @Test fun pathPartsAndControlCharactersDropped() {
    assertEquals("b.png", ShareName.safe("../a/b.png"))
    assertEquals("b.png", ShareName.safe("..\\b.png"))
    assertEquals("ab", ShareName.safe("a\u0000b\n"))
  }

  @Test fun emptyOrDotsFallBack() {
    for (bad in listOf("", "  ", ".", "..", "a/", "x/..")) assertEquals(ShareName.FALLBACK, ShareName.safe(bad))
  }

  @Test fun longNamesKeepTheExtension() {
    val got = ShareName.safe("a".repeat(300) + ".webp")
    assertEquals(ShareName.MAX_CHARS, got.length)
    assertEquals(true, got.endsWith(".webp"))
  }
}
