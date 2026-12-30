package dev.ridealong

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** This phone's Ridealong identity. */
data class Device(val id: String, val secret: String, val channelKey: String)

/**
 * Keeps the Supabase address, and this phone's identity there: the device id and channel in private preferences, and the device secret
 * encrypted with a key that never leaves Android's keystore. No backup: the
 * manifest turns backup off, so a new phone simply registers again.
 */
class DeviceStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("ridealong_device", Context.MODE_PRIVATE)

    /** Where to connect, or null until setup is done. A personal build brings its own address. */
    fun server(): Server? {
        val url = prefs.getString(KEY_URL, null)
        val key = prefs.getString(KEY_KEY, null)
        if (url != null && key != null) return Server(url, key)
        val builtIn = Server.of(BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY) ?: return null
        prefs.edit().putString(KEY_URL, builtIn.url).putString(KEY_KEY, builtIn.key).commit()
        return builtIn
    }

    /** Saves the server and this phone's identity on it together, so they can't get mixed up. */
    @Synchronized
    fun saveSetup(server: Server, device: Device) {
        val sealed = seal(device.secret)
        prefs.edit()
            .putString(KEY_URL, server.url)
            .putString(KEY_KEY, server.key)
            .putString(KEY_ID, device.id)
            .putString(KEY_CHANNEL, device.channelKey)
            .putString(KEY_SECRET, sealed)
            .commit()
    }

    @Synchronized
    fun load(): Device? {
        val id = prefs.getString(KEY_ID, null) ?: return null
        val channel = prefs.getString(KEY_CHANNEL, null) ?: return null
        val sealed = prefs.getString(KEY_SECRET, null) ?: return null
        val secret = runCatching { open(sealed) }.getOrNull() ?: return null
        return Device(id, secret, channel)
    }

    /** Forgets this phone's identity but keeps the server address. */
    @Synchronized
    fun clearDevice() {
        prefs.edit().remove(KEY_ID).remove(KEY_CHANNEL).remove(KEY_SECRET).commit()
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun seal(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val out = cipher.iv + cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun open(sealed: String): String {
        val all = Base64.decode(sealed, Base64.NO_WRAP)
        val iv = all.copyOfRange(0, IV_BYTES)
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(all.copyOfRange(IV_BYTES, all.size)), Charsets.UTF_8)
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val ALIAS = "ridealong-device-secret"
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val KEY_URL = "server_url"
        const val KEY_KEY = "server_key"
        const val KEY_ID = "device_id"
        const val KEY_CHANNEL = "channel_key"
        const val KEY_SECRET = "device_secret"
    }
}
