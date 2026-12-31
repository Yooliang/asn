package tw.yooliang.asn

import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcher
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import org.junit.Assert.assertEquals
import org.junit.Test

class LastBackTest {
  private var closed = 0
  private var background = 0
  private var pages = 0
  private val dispatcher = OnBackPressedDispatcher { closed++ }
  private val screen = object : LifecycleOwner {
    override val lifecycle: LifecycleRegistry = LifecycleRegistry.createUnsafe(this)
  }

  private fun pageFirst() {
    dispatcher.addCallback(screen, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (pages > 0) {
          pages--
          return
        }
        isEnabled = false
        dispatcher.onBackPressed()
        isEnabled = true
      }
    })
  }

  private fun open(ours: Boolean) {
    if (ours) LastBack.leaveOpen(dispatcher) { background++ }
    pageFirst()
    pageFirst()
    screen.lifecycle.currentState = Lifecycle.State.RESUMED
  }

  private fun back(times: Int = 1) = repeat(times) { dispatcher.onBackPressed() }

  @Test fun withoutItTheLastBackClosesTheApp() {
    open(ours = false)
    back()
    assertEquals(1, closed)
  }

  @Test fun lastBackGoesToTheBackgroundAndTheAppStaysOpen() {
    open(ours = true)
    back()
    assertEquals(listOf(1, 0), listOf(background, closed))
  }

  @Test fun pagesInsideGoBackFirst() {
    open(ours = true)
    pages = 2
    back(2)
    assertEquals(listOf(0, 0, 0), listOf(pages, background, closed))
    back()
    assertEquals(listOf(1, 0), listOf(background, closed))
  }

  @Test fun orderHoldsAfterLeavingAndComingBack() {
    open(ours = true)
    back()
    screen.lifecycle.currentState = Lifecycle.State.CREATED
    screen.lifecycle.currentState = Lifecycle.State.RESUMED
    pages = 1
    back()
    assertEquals(listOf(0, 1, 0), listOf(pages, background, closed))
    back()
    assertEquals(listOf(2, 0), listOf(background, closed))
  }
}
