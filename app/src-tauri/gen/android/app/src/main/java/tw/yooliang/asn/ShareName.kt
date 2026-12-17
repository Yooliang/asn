package tw.yooliang.asn

object ShareName {
  const val DIR = "share"
  const val KEEP_MS = 24L * 60 * 60 * 1000
  const val FALLBACK = "file"
  const val MAX_CHARS = 80

  fun safe(name: String): String {
    val last = name.substringAfterLast('/').substringAfterLast('\\')
    val clean = last.filterNot { it.isISOControl() }.takeLast(MAX_CHARS).trim()
    return if (clean.isEmpty() || clean.all { it == '.' }) FALLBACK else clean
  }
}
