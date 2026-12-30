package dev.ridealong

import android.view.View
import android.view.WindowInsets

/** Pads this view so nothing sits under the status bar, navigation bar or camera cutout. */
internal fun View.keepClearOfSystemBars() {
    setOnApplyWindowInsetsListener { v, insets ->
        val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        v.setPadding(i.left, i.top, i.right, i.bottom)
        WindowInsets.CONSUMED
    }
}
