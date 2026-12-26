package me.hezy.connect

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** [again]: a first try got no answer, so it may have been the one that counted. */
class ApiException(val status: Int, message: String, val again: Boolean = false) : IOException(message)

/**
 * Thin client. Throws [ApiException] on an error status, [IOException] when unreachable. With a [wire] everything goes to the PC itself,
 * encrypted, and otherwise to the server on the web.
 */
class Api(private val baseUrl: String, private val token: String?, private val wire: Wire? = null) {
    suspend fun get(path: String) = json(twice { call("GET", "/api/$path", hurry = it) })

    /** The server takes every one of these a second time without harm. Only a code for pairing is [once] used up. */
    suspend fun post(path: String, body: JSONObject = JSONObject(), once: Boolean = false): JSONObject {
        val bytes = body.toString().toByteArray()
        suspend fun send(hurry: Boolean) = call("POST", "/api/$path", bytes, "application/json", hurry)
        return json(if (once) send(false) else twice { send(it) })
    }

    /**
     * One lost answer on the way is common on the move, and most of the time the next one arrives. The first try is in a hurry: when it hears
     * nothing, it most likely sits on a connection that is dead, and the second one gets a new one.
     */
    private suspend fun twice(call: suspend (hurry: Boolean) -> ByteArray): ByteArray {
        try {
            return call(true)
        } catch (e: IOException) {
            if (e is ApiException && e.status < 500 || e is PcAway) throw e
        }
        delay(200)
        try {
            return call(false)
        } catch (e: ApiException) {
            throw ApiException(e.status, e.message.orEmpty(), again = true)
        }
    }

    suspend fun download(id: String): ByteArray = call("GET", "/api/file?id=$id")

    /** A part of a file from the PC. The server only gives it out once. */
    suspend fun part(id: String): ByteArray = call("GET", "/api/file?id=$id&once=1")

    suspend fun upload(id: String, bytes: ByteArray) {
        call("PUT", "/api/file?id=$id", bytes, "application/octet-stream")
    }

    /** The newest version of the app that is offered here. */
    suspend fun version() = json(web("GET", "/version.json", null, null, hurry = false, follow = true))

    private fun json(bytes: ByteArray) =
        runCatching { JSONObject(String(bytes)) }.getOrElse { throw IOException("Unexpected answer from the server") }

    private fun checked(status: Int, answer: ByteArray): ByteArray {
        if (status in 200..299) return answer
        val reason = runCatching { JSONObject(String(answer)).getString("error") }.getOrNull()
        throw ApiException(status, reason ?: "Server answered $status")
    }

    private suspend fun call(method: String, path: String, body: ByteArray? = null, type: String? = null, hurry: Boolean = false): ByteArray =
        if (wire == null || !path.startsWith("/api/")) web(method, path, body, type, hurry)
        else wire.call(method, path.removePrefix("/api/"), body, type, if (path.startsWith("/api/file")) 120_000 else if (hurry) 6_000 else 14_000).let { (status, answer) -> checked(status, answer) }

    private suspend fun web(method: String, path: String, body: ByteArray?, type: String?, hurry: Boolean, follow: Boolean = false): ByteArray =
        withContext(Dispatchers.IO) {
            val http = URL(baseUrl + path).openConnection() as HttpURLConnection
            var done = false
            val file = path.startsWith("/api/file")
            if (!file) open += http
            try {
                http.requestMethod = method
                http.connectTimeout = if (hurry) 4_000 else 8_000
                http.readTimeout = if (file) 60_000 else if (hurry) 5_000 else 12_000
                http.instanceFollowRedirects = follow
                token?.let { http.setRequestProperty("Authorization", "Bearer $it") }
                if (body != null) {
                    http.doOutput = true
                    http.setRequestProperty("Content-Type", type)
                    // Android can repeat a small one by itself when the kept connection turns out to be dead.
                    if (body.size > 200_000) http.setFixedLengthStreamingMode(body.size)
                    http.outputStream.use { it.write(body) }
                }
                val status = http.responseCode
                val answer = (if (status < 400) http.inputStream else http.errorStream)?.use { it.readBytes() } ?: ByteArray(0)
                done = true
                checked(status, answer)
            } finally {
                open -= http
                // A connection that was read to its end stays open for the next call. That saves most of the time a call takes.
                if (!done) http.disconnect()
            }
        }

    /** Loads the newest version of the app into [to]. [onProgress] gets how much of it is there, from 0 to 1. */
    suspend fun newestApp(to: java.io.File, onProgress: (Float) -> Unit) = withContext(Dispatchers.IO) {
        val http = URL("$baseUrl/claude-connect.apk").openConnection() as HttpURLConnection
        try {
            http.connectTimeout = 8_000
            http.readTimeout = 30_000
            if (http.responseCode != 200) throw IOException("Server answered ${http.responseCode}")
            val all = http.contentLength.coerceAtLeast(1)
            http.inputStream.use { input ->
                to.outputStream().use { output ->
                    val part = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        val n = input.read(part)
                        if (n < 0) break
                        ensureActive()
                        output.write(part, 0, n)
                        done += n
                        onProgress((done.toFloat() / all).coerceAtMost(1f))
                    }
                }
            }
        } finally {
            http.disconnect()
        }
    }

    /** Hears what the server's database calls out, until the connection ends. [onData] gets the text of every event. */
    suspend fun listen(url: String, key: String, onOpen: () -> Unit, onData: (String) -> Unit) {
        val at = URL(url).let { if (BuildConfig.ALLOW_HTTP && it.host == "127.0.0.1") URL(it.protocol, URL(baseUrl).host, it.port, it.file) else it }
        val http = at.openConnection() as HttpURLConnection
        coroutineScope {
            val reading = launch(Dispatchers.IO) {
                http.requestMethod = "POST"
                http.connectTimeout = 6_000
                // A line that died without a word must not look alive forever. Most of the time [Repo] notices sooner.
                http.readTimeout = 100_000
                http.setRequestProperty("Authorization", "Bearer $key")
                http.setRequestProperty("Accept", "text/event-stream")
                http.setRequestProperty("Accept-Encoding", "identity")
                val status = http.responseCode
                if (status != 200) throw ApiException(status, "Server answered $status")
                http.inputStream.bufferedReader().useLines { lines ->
                    for (line in lines) {
                        if (line.startsWith("data: subscribe,")) onOpen()
                        // data: message,<channel>,<text>
                        if (line.startsWith("data: message,")) onData(line.substringAfter("data: message,").substringAfter(','))
                    }
                }
            }
            try {
                reading.join()
            } finally {
                // Reading blocks, so only cutting the line ends it.
                withContext(NonCancellable + Dispatchers.IO) { http.disconnect() }
            }
        }
    }

    companion object {
        /** Calls that are under way, without files. */
        private val open = ConcurrentHashMap.newKeySet<HttpURLConnection>()

        /** Ends them all, because the network they run on is gone. They would find out only after a long wait. */
        suspend fun cut() = withContext(Dispatchers.IO) { open.toList().forEach { runCatching { it.disconnect() } } }
    }
}
