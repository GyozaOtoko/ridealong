package dev.ridealong

import android.graphics.Color
import android.text.method.PasswordTransformationMethod
import android.view.Gravity
import android.view.View
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Puts a show/hide eye next to [field]. This keeps the value out of screenshots and
 * photos; it is a courtesy, not a security control. [name] is read out by TalkBack.
 */
fun withRevealButton(field: TextView, name: String, hidden: Boolean): View {
    val context = field.context
    val size = (48 * context.resources.displayMetrics.density).toInt()
    var isHidden = hidden
    val eye = ImageButton(context).apply { setBackgroundColor(Color.TRANSPARENT) }

    fun apply() {
        val start = field.selectionStart
        val end = field.selectionEnd
        field.transformationMethod = if (isHidden) PasswordTransformationMethod.getInstance() else null
        if (field is EditText && start >= 0 && end >= 0) field.setSelection(start, end)
        eye.setImageResource(if (isHidden) R.drawable.ic_show else R.drawable.ic_hide)
        eye.contentDescription = context.getString(if (isHidden) R.string.show_value else R.string.hide_value, name)
    }
    eye.setOnClickListener {
        isHidden = !isHidden
        apply()
    }
    apply()

    return LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(field, LinearLayout.LayoutParams(0, -2, 1f))
        addView(eye, LinearLayout.LayoutParams(size, size))
    }
}
