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

  @Test fun stageWritesOneFileAndDropsOldOnes() {
    val cache = java.nio.file.Files.createTempDirectory("share").toFile()
    try {
      val old = ShareName.stage(cache, "old.txt", byteArrayOf(1), now = 1_000L)
      old.parentFile!!.setLastModified(1_000L)
      val fresh = ShareName.stage(cache, "../a/b.webp", byteArrayOf(1, 2, 3), now = ShareName.KEEP_MS + 5_000L)
      assertEquals("b.webp", fresh.name)
      assertEquals(listOf<Byte>(1, 2, 3), fresh.readBytes().toList())
      assertEquals(true, fresh.canonicalPath.startsWith(java.io.File(cache, ShareName.DIR).canonicalPath))
      assertEquals(false, old.exists())
    } finally { cache.deleteRecursively() }
  }

  @Test fun longNamesDoNotStartWithHalfACharacter() {
    val got = ShareName.safe("\uD83D\uDE00".repeat(50) + ".jpeg")
    assertEquals(false, got.first().isLowSurrogate())
    assertEquals(ShareName.MAX_CHARS - 1, got.length)
    assertEquals(true, got.endsWith(".jpeg"))
  }
}
