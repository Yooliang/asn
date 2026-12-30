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

class LockCountTest {
  @get:Rule val tmp = TemporaryFolder()

  private lateinit var dir: File

  @Before fun setUp() {
    dir = File(tmp.root, ".irori-asn/consent")
  }

  private val warned = mutableListOf<String>()

  private fun counter(boot: Int) = LockCount(dir, boot) { what, _ -> warned += what }

  private fun parts(): List<String> = File(dir, "locks").readText().split(" ")

  @Test fun startsAtZeroAndAddsOnePerLock() {
    val c = counter(12)
    assertEquals(listOf("12", "0"), listOf(parts()[0], parts()[2]))
    val run = parts()[1]
    repeat(11) { c.locked() }
    assertEquals(listOf("12", run, "11"), parts())
    assertEquals(listOf("locks"), dir.list()!!.toList())
    assertEquals(emptyList<String>(), warned)
  }

  @Test fun appRestartKeepsCounting() {
    val first = counter(12)
    repeat(3) { first.locked() }
    val run = parts()[1]
    counter(12).locked()
    assertEquals(listOf("12", run, "4"), parts())
  }

  @Test fun phoneRestartBrokenFileOrUnknownBootStartsOver() {
    counter(12).locked()
    val run = parts()[1]
    counter(13)
    assertNotEquals(run, parts()[1])
    assertEquals("0", parts()[2])
    for (bad in listOf("", "13 a", "13 a x", "x a 1", "13  1", "13 a -1")) {
      File(dir, "locks").writeText(bad)
      counter(13)
      assertEquals(bad, "0", parts()[2])
      assertNotEquals(bad, "a", parts()[1])
    }
    assertEquals(2, warned.size)
    counter(0).locked()
    val unknown = parts()[1]
    counter(0)
    assertNotEquals(unknown, parts()[1])
  }

  @Test fun unableToWriteLeavesNoOldCount() {
    val c = counter(12)
    assertTrue(File(dir, "locks.scan").mkdir())
    c.locked()
    assertFalse(File(dir, "locks").exists())
    assertEquals(1, warned.size)
  }
}
