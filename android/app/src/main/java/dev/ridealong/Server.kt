package dev.ridealong

/** The Supabase project this app talks to. The publishable key is a client key, not a secret. */
data class Server(val url: String, val key: String) {
    companion object {
        private val URL_SHAPE = Regex("https://[a-z0-9-]+(\\.[a-z0-9-]+)+")
        private val KEY_SHAPE = Regex("sb_publishable_[A-Za-z0-9_-]+")

        /** Tidies a pasted address down to "https://host", or null if it isn't one. */
        fun cleanUrl(text: String): String? {
            val typed = text.trim().lowercase()
            val withScheme = if ("://" in typed) typed else "https://$typed"
            val host = withScheme.substringAfter("://").substringBefore('/')
            return (withScheme.substringBefore("://") + "://" + host).takeIf { URL_SHAPE.matches(it) }
        }

        fun cleanKey(text: String): String? = text.trim().takeIf { KEY_SHAPE.matches(it) }

        fun of(url: String, key: String): Server? {
            return Server(cleanUrl(url) ?: return null, cleanKey(key) ?: return null)
        }
    }
}
