package dev.ridealong

import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

class ApiException(val status: Int, body: String) : Exception("Ridealong server answered $status: ${body.take(200)}") {
    val unknownDevice = body.contains("unknown device", ignoreCase = true)
}

data class PairingCode(val code: String, val expiresAt: String)
data class LinkedAgent(val id: String, val name: String, val createdAt: String)

/**
 * Calls the functions in supabase/migrations with the project's publishable key.
 * Every call blocks, so run them off the main thread.
 */
object RidealongApi {
    private fun rpc(server: Server, function: String, body: JSONObject): String {
        val url = URL(server.url + "/rest/v1/rpc/" + function)
        val conn = url.openConnection() as HttpsURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.useCaches = false
            conn.setRequestProperty("apikey", server.key)
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Accept", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            if (status !in 200..299) throw ApiException(status, text)
            return text
        } finally {
            conn.disconnect()
        }
    }

    private fun auth(device: Device) = JSONObject()
        .put("p_device_id", device.id)
        .put("p_secret", device.secret)

    fun registerDevice(server: Server): Device {
        val row = JSONArray(rpc(server, "register_device", JSONObject())).getJSONObject(0)
        return Device(row.getString("device_id"), row.getString("device_secret"), row.getString("channel_key"))
    }

    fun createPairingCode(server: Server, device: Device): PairingCode {
        val row = JSONArray(rpc(server, "create_pairing_code", auth(device))).getJSONObject(0)
        return PairingCode(row.getString("code"), row.getString("expires_at"))
    }

    fun listLinkedAgents(server: Server, device: Device): List<LinkedAgent> {
        val rows = JSONArray(rpc(server, "list_connections", auth(device)))
        return (0 until rows.length()).map { i ->
            val r = rows.getJSONObject(i)
            LinkedAgent(r.getString("id"), r.getString("client_name"), r.getString("created_at"))
        }
    }

    fun unlink(server: Server, device: Device, agentId: String): Boolean =
        rpc(server, "revoke_connection", auth(device).put("p_connection_id", agentId)).trim() == "true"

    /** The stored device, or a new one registered now. Blocks. */
    @Synchronized
    fun ensureDevice(store: DeviceStore, server: Server): Device =
        store.load() ?: registerDevice(server).also { store.saveSetup(server, it) }

    /**
     * Checks that [server] really works, then switches to it. Nothing is saved if it
     * doesn't. Keeps this phone's identity, and its linked agents, if the server knows it.
     */
    @Synchronized
    fun connect(store: DeviceStore, server: Server) {
        val current = store.server()
        val known = store.load()?.takeIf { current == null || current.url == server.url }
        val device = known?.takeIf {
            try {
                listLinkedAgents(server, it)
                true
            } catch (e: ApiException) {
                if (!e.unknownDevice) throw e
                false
            }
        }
        store.saveSetup(server, device ?: registerDevice(server))
    }
}
