package tw.yooliang.asn

object PickTypes {
  fun wantsImages(accept: Array<String>?, capture: Boolean): Boolean =
    !capture && accept.orEmpty().any { it.trim().lowercase().startsWith("image/") }

  fun mimeTypes(accept: Array<String>?, byExtension: (String) -> String?): Array<String> {
    val out = LinkedHashSet<String>()
    for (raw in accept.orEmpty()) {
      val a = raw.trim().lowercase()
      when {
        a.isEmpty() -> {}
        a.startsWith(".") -> byExtension(a.substring(1))?.let { out.add(it) }
        a.contains('/') -> out.add(a)
      }
    }
    return if (out.isEmpty()) arrayOf("*/*") else out.toTypedArray()
  }
}
