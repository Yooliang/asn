package tw.yooliang.asn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QuotaFitTest {
  private val keys = listOf("claude|a", "claude|b", "claude|c", "codex|a")

  @Test
  fun `大塊放得下幾列照高度算_至少一列`() {
    assertEquals(4, QuotaFit.rows(200, 0))
    assertEquals(7, QuotaFit.rows(284, 0))
    assertEquals(2, QuotaFit.rows(200, 2))
    assertEquals(1, QuotaFit.rows(40, 0))
  }

  @Test
  fun `下面那行字太長就算兩行_沒有字不佔位置`() {
    assertEquals(0, QuotaFit.footLines(0, 358))
    assertEquals(1, QuotaFit.footLines(20, 358))
    assertEquals(2, QuotaFit.footLines(40, 358))
  }

  @Test
  fun `一排放不下的廠牌_留一格寫還有幾家`() {
    assertEquals(4, QuotaFit.briefs(358, 4))
    assertEquals(3, QuotaFit.briefs(358, 7))
    assertEquals(1, QuotaFit.briefs(100, 7))
  }

  @Test
  fun `點名稱換同一家的下一個_最後一個再回到第一個`() {
    assertEquals("claude|b", QuotaFit.next(keys, "claude|a"))
    assertEquals("claude|a", QuotaFit.next(keys, "claude|c"))
    assertEquals("codex|a", QuotaFit.next(keys, "codex|a"))
    assertEquals("claude|b", QuotaFit.next(keys, null))
    assertNull(QuotaFit.next(emptyList(), "claude|a"))
  }

  @Test
  fun `選的帳號不見了就停在同一家_整家都不見才回到最前面`() {
    assertEquals(3, QuotaFit.chosen(keys, "codex|gone"))
    assertEquals(0, QuotaFit.chosen(keys, "grok|a"))
    assertEquals(listOf(0, 1, 2), QuotaFit.siblings(keys, 1))
  }

  @Test
  fun `五個以內畫圓點_超過寫第幾個`() {
    assertEquals("", QuotaFit.place(1, 5))
    assertEquals("3／8", QuotaFit.place(2, 8))
  }

  @Test
  fun `小塊太矮就只寫一行`() {
    assertTrue(QuotaFit.secondLine(170))
    assertFalse(QuotaFit.secondLine(140))
  }
}
