package tw.yooliang.asn

object QuotaFit {
  private const val BIG_CHROME = 92
  private const val BIG_ROW = 26
  private const val BIG_LINE = 18
  private const val BRIEF_WIDTH = 70
  private const val STRIP_CHROME = 32
  private const val SMALL_TWO_LINES = 160
  private const val DOTS_MOST = 5

  fun rows(heightDp: Int, footLines: Int): Int = ((heightDp - BIG_CHROME - footLines * BIG_LINE) / BIG_ROW).coerceAtLeast(1)

  fun footLines(chars: Int, widthDp: Int): Int = if (chars == 0) 0 else (chars * 12 + widthDp - 33) / (widthDp - 32).coerceAtLeast(1)

  fun briefs(widthDp: Int, vendors: Int): Int {
    val room = ((widthDp - STRIP_CHROME) / BRIEF_WIDTH).coerceAtLeast(1)
    return if (vendors <= room) vendors else (room - 1).coerceAtLeast(1)
  }

  fun secondLine(heightDp: Int): Boolean = heightDp >= SMALL_TWO_LINES

  fun place(at: Int, count: Int): String = if (count > DOTS_MOST) "${at + 1}／$count" else ""

  fun chosen(keys: List<String>, want: String?): Int {
    val exact = keys.indexOf(want)
    if (exact >= 0 || want == null) return exact.coerceAtLeast(0)
    return keys.indexOfFirst { vendorOf(it) == vendorOf(want) }.coerceAtLeast(0)
  }

  fun siblings(keys: List<String>, at: Int): List<Int> = keys.indices.filter { vendorOf(keys[it]) == vendorOf(keys[at]) }

  fun next(keys: List<String>, want: String?): String? {
    if (keys.isEmpty()) return null
    val at = chosen(keys, want)
    val same = siblings(keys, at)
    return keys[same[(same.indexOf(at) + 1) % same.size]]
  }

  private fun vendorOf(key: String): String = key.substringBefore('|')
}
