package dev.ridealong

/**
 * The same live preview, opened from the phone screen. Works in the phone's split
 * screen, and keeps the phone's status and navigation bars visible. It is a separate
 * activity so that opening it never disturbs the one on the car screen.
 */
class PhonePreviewActivity : MainActivity() {
    override val fullScreen = false
}
