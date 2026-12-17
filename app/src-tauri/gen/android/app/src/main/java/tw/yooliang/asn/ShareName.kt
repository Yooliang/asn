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

  fun stage(cacheDir: java.io.File, name: String, bytes: ByteArray, now: Long = System.currentTimeMillis()): java.io.File {
    val root = java.io.File(cacheDir, DIR)
    root.listFiles()?.forEach { if (now - it.lastModified() > KEEP_MS) it.deleteRecursively() }
    val slot = java.io.File(root, now.toString()).apply { mkdirs() }
    return java.io.File(slot, safe(name)).apply { writeBytes(bytes) }
  }
}
