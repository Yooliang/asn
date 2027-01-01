package tw.yooliang.asn

import android.webkit.WebChromeClient
import java.lang.reflect.Modifier
import org.junit.Assert.assertEquals
import org.junit.Test

class PhotoChromeClientTest {
  private val oldOnes = setOf("onShowCustomView/3", "onExceededDatabaseQuota/6", "onReachedMaxAppCacheSize/3", "onJsTimeout/0", "onConsoleMessage/3")

  private fun key(method: String, n: Int) = "$method/$n"

  @Test fun everyCallbackIsPassedOn() {
    val mine = PhotoChromeClient::class.java.declaredMethods.map { key(it.name, it.parameterCount) + it.parameterTypes.joinToString(",") { p -> p.name } }.toSet()
    val missing = WebChromeClient::class.java.declaredMethods
      .filter { Modifier.isPublic(it.modifiers) && !Modifier.isStatic(it.modifiers) && !Modifier.isFinal(it.modifiers) }
      .filter { !it.isAnnotationPresent(Deprecated::class.java) && !it.isAnnotationPresent(java.lang.Deprecated::class.java) }
      .filter { key(it.name, it.parameterCount) !in oldOnes }
      .map { key(it.name, it.parameterCount) + it.parameterTypes.joinToString(",") { p -> p.name } }
      .filter { it !in mine }
      .sorted()
    assertEquals(emptyList<String>(), missing)
  }
}
