package tw.yooliang.asn

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class PickTypesTest {
  private val ext = mapOf("pdf" to "application/pdf", "txt" to "text/plain")

  @Test fun picksPhotosOnlyWhenNotTakingOne() {
    assertEquals(true, PickTypes.wantsImages(arrayOf("image/*"), false))
    assertEquals(true, PickTypes.wantsImages(arrayOf(".pdf", " Image/* "), false))
    assertEquals(false, PickTypes.wantsImages(arrayOf("image/*"), true))
    assertEquals(false, PickTypes.wantsImages(arrayOf(".pdf", "text/plain"), false))
    assertEquals(false, PickTypes.wantsImages(arrayOf(), false))
    assertEquals(false, PickTypes.wantsImages(null, false))
  }

  @Test fun extensionsBecomeTypesOnceEach() {
    assertArrayEquals(arrayOf("image/*"), PickTypes.mimeTypes(arrayOf("image/*")) { ext[it] })
    assertArrayEquals(arrayOf("application/pdf", "text/plain", "image/*"), PickTypes.mimeTypes(arrayOf(".pdf", ".TXT", ".pdf", "image/*", ".nope", "")) { ext[it] })
    assertArrayEquals(arrayOf("*/*"), PickTypes.mimeTypes(arrayOf(".nope")) { ext[it] })
    assertArrayEquals(arrayOf("*/*"), PickTypes.mimeTypes(null) { ext[it] })
  }
}
