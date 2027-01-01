package tw.yooliang.asn

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BootMarkTest {
  @get:Rule val tmp = TemporaryFolder()

  private lateinit var dir: File
  private val warned = mutableListOf<Exception>()

  @Before fun setUp() {
    dir = File(tmp.root, ".irori-asn/consent")
  }

  private fun mark(boot: Int): String {
    BootMark.save(dir, boot) { warned += it }
    return File(dir, "boot").readText()
  }

  @Test fun appRestartKeepsTheMarkAndPhoneRestartChangesIt() {
    assertEquals("12", mark(12))
    assertEquals("12", mark(12))
    assertEquals("13", mark(13))
    assertEquals(0, warned.size)
  }

  @Test fun unknownBootNeverMatchesAnEarlierOne() {
    val first = mark(0)
    assertTrue(first.isNotEmpty())
    assertNotEquals(first, mark(0))
  }

  @Test fun unableToWriteLeavesNoOldMark() {
    mark(12)
    dir.deleteRecursively()
    dir.writeText("in the way")
    BootMark.save(dir, 13) { warned += it }
    assertFalse(File(dir, "boot").exists())
    assertEquals(1, warned.size)
  }
}
