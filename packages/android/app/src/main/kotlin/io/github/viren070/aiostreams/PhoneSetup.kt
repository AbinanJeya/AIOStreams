package io.github.viren070.aiostreams

import android.content.Context
import java.io.InputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Fork only. A page this TV serves to a phone on the same network, which hands over the server's
 * address and approves the TV's Quick Connect code. The phone sends its password to that server
 * itself, so none comes through here. The path holds a secret that only the QR code shows.
 */
class PhoneSetup(private val context: Context, private val send: (JsonObject) -> Unit) {
    private val secret = ByteArray(16).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }
    private val workers = ThreadPoolExecutor(0, 8, 10, TimeUnit.SECONDS, SynchronousQueue())
    private var socket: ServerSocket? = null

    /** What the page last said: its server, the code to approve, or what went wrong. */
    @Volatile
    private var state = JsonObject(emptyMap())

    fun handle(type: String, message: JsonObject): Boolean {
        when (type) {
            "phone-setup" -> {
                state = JsonObject(message.filterKeys { it in SHARED })
                thread { announce() }
            }
            "phone-setup-stop" -> release()
            else -> return false
        }
        return true
    }

    @Synchronized
    fun release() {
        socket?.close()
        socket = null
        state = JsonObject(emptyMap())
    }

    @Synchronized
    private fun announce() {
        val address = localAddress()
        val open = socket ?: runCatching { ServerSocket(0) }.getOrNull()?.also { made ->
            socket = made
            thread(isDaemon = true) { accept(made) }
        }
        send(buildJsonObject {
            put("type", "phone-setup")
            put("url", if (address == null || open == null) null else "http://$address:${open.localPort}/$secret")
        })
    }

    private fun accept(server: ServerSocket) {
        while (true) {
            val client = runCatching { server.accept() }.getOrNull() ?: return
            runCatching { workers.execute { client.use { runCatching { answer(it) } } } }
                .onFailure { client.close() }
        }
    }

    private fun answer(client: Socket) {
        client.soTimeout = 5000
        val input = client.getInputStream().buffered()
        val (method, path) = line(input).split(' ').also { if (it.size < 2) return }
        var length = 0
        while (true) {
            val header = line(input).ifEmpty { break }
            if (header.startsWith("content-length:", ignoreCase = true)) {
                length = header.substringAfter(':').trim().toIntOrNull() ?: 0
            }
        }
        when ("$method $path") {
            "GET /$secret" -> reply(client, "200 OK", "text/html", page())
            "GET /$secret/state" -> reply(client, "200 OK", "application/json", state.toString().toByteArray())
            "POST /$secret/server" -> {
                val url = String(body(input, length))
                // A server already chosen on the TV stays.
                val taken = "server" !in state && Regex("https?://\\S+").matches(url)
                if (taken) {
                    state = JsonObject(emptyMap())
                    send(buildJsonObject {
                        put("type", "phone-server")
                        put("url", url)
                    })
                }
                reply(client, if (taken) "200 OK" else "409 Conflict", "text/plain", ByteArray(0))
            }
            else -> reply(client, "404 Not Found", "text/plain", ByteArray(0))
        }
    }

    private fun page() = context.resources.openRawResource(R.raw.phone_setup).use { it.readBytes() }

    private fun line(input: InputStream): String {
        val text = StringBuilder()
        while (true) {
            val next = input.read()
            if (next == -1 || next == '\n'.code) return text.toString().trimEnd('\r')
            check(text.length < 8192) { "Too long" }
            text.append(next.toChar())
        }
    }

    private fun body(input: InputStream, length: Int): ByteArray {
        check(length in 0..4096) { "Too long" }
        val bytes = ByteArray(length)
        var read = 0
        while (read < length) {
            val count = input.read(bytes, read, length - read)
            check(count > 0) { "Cut short" }
            read += count
        }
        return bytes
    }

    private fun reply(client: Socket, status: String, type: String, body: ByteArray) {
        val head = listOf(
            "HTTP/1.1 $status",
            "Content-Type: $type; charset=utf-8",
            "Content-Length: ${body.size}",
            "Cache-Control: no-store",
            // Keeps the secret in the address from the server the page signs in to.
            "Referrer-Policy: no-referrer",
            "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
                "connect-src *; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
            "Connection: close",
        ).joinToString("\r\n", postfix = "\r\n\r\n")
        client.getOutputStream().run {
            write(head.toByteArray() + body)
            flush()
        }
    }

    /** This TV's address on the home network, before any other it has. */
    private fun localAddress(): String? = runCatching {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback && !it.isPointToPoint }
            .sortedBy { !it.name.startsWith("wlan") && !it.name.startsWith("eth") }
            .flatMap { it.inetAddresses.toList() }
            .firstOrNull { it is Inet4Address && it.isSiteLocalAddress }
            ?.hostAddress
    }.getOrNull()

    private companion object {
        val SHARED = setOf("server", "code", "problem")
    }
}
