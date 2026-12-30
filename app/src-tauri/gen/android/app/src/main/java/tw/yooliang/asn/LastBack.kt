package tw.yooliang.asn

import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcher

object LastBack {
  fun leaveOpen(dispatcher: OnBackPressedDispatcher, toBackground: () -> Unit) {
    dispatcher.addCallback(object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() = toBackground()
    })
  }
}
