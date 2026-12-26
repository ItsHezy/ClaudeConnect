package me.hezy.connect

import android.content.SharedPreferences
import android.util.Base64
import androidx.core.content.edit
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.math.BigInteger
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.Inflater
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/** The PC is off, asleep, offline or, without a server on the web, in another network than the phone. */
class PcAway : IOException("Dein PC ist gerade nicht erreichbar.")

/** The PC does not want this phone: the code was wrong or used up. */
class NotWanted(message: String) : IOException(message)

/** What a code of 16 letters says: where the PC is, and the secret between the two. It works without a server on the web. */
class DirectCode(val address: String, val secret: String) {
    companion object {
        const val LENGTH = 16
        private const val LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

        /** Null when there is a slip in it. The PC's side is `directCode` in skill/text-me/home.mjs. */
        fun read(code: String): DirectCode? {
            val digits = code.map { LETTERS.indexOf(it) }
            if (code.length != LENGTH || -1 in digits) return null
            val number = digits.take(7).fold(0L) { sum, n -> sum * LETTERS.length + n }
            val parts = listOf(24, 16, 8, 0).map { (number shr it and 255).toInt() }
            val check = (parts + digits.drop(7)).foldIndexed(0) { i, sum, n -> (sum * 7 + n + i) % 65_521 } % 6
            return if (number shr 32 == check.toLong()) DirectCode(parts.joinToString("."), code.drop(7)) else null
        }
    }
}

/**
 * The line to the PC. Everything on it is encrypted with a key that only this phone and the PC have. It runs straight to the PC where that
 * works, and otherwise through the server, which passes on packets it cannot read. The PC's side with the format is skill/text-me/wire.mjs.
 */
class Wire(private val prefs: SharedPreferences, private val scope: CoroutineScope, private val web: () -> Api?, private val onEvent: (String) -> Unit) {
    enum class Way { Direct, Relay }

    /** Whether this phone and its PC know each other's key. Before that, everything goes through the server as in version 2. */
    val joined get() = prefs.contains("secret")

    private val secret get() = prefs.getString("secret", null)?.let(::unb64)

    /** Where the PC says it can be reached, as "address:port". */
    private var doors: List<String>
        get() = runCatching { JSONArray(prefs.getString("doors", null) ?: "[]").strings() }.getOrDefault(emptyList())
        set(value) = prefs.edit { putString("doors", JSONArray(value).toString()) }

    @Volatile
    private var current: Session? = null
    private val opening = Mutex()

    /** How the phone talks to the PC right now. Null while it does not. */
    val way get() = current?.takeIf { it.alive }?.way

    /** Eight groups of digits. The PC shows the same ones if nobody sits in between. */
    val number: String
        get() {
            val hash = MessageDigest.getInstance("SHA-256").digest("claude-connect number".toByteArray() + (secret ?: return ""))
            return (0 until 8).joinToString(" ") { i -> "%03d".format((ByteBuffer.wrap(hash, i * 2, 2).short.toInt() and 0xffff) % 1000) }
        }

    // ---- Asking

    suspend fun call(method: String, path: String, body: ByteArray?, type: String?, patience: Long): Pair<Int, ByteArray> {
        val session = session()
        try {
            return session.call(method, path, body, type, patience)
        } catch (e: IOException) {
            // Whatever it was, a new session is the better bet for the next try.
            if (current === session) current = null
            session.end()
            throw e
        }
    }

    /** The one in use, or a new one. */
    suspend fun session(): Session = current?.takeIf { it.alive } ?: opening.withLock {
        current?.takeIf { it.alive }?.let { return it }
        // Several want something at the same time. If it just failed for one of them, it would for the others.
        failure?.takeIf { System.currentTimeMillis() - it.first < 1_500 }?.let { throw it.second }
        try {
            use(connect())
        } catch (e: IOException) {
            failure = System.currentTimeMillis() to e
            throw e
        }
    }

    /** A way straight to the PC that was found in the meantime is better than [new]. */
    @Synchronized
    private fun use(new: Session): Session {
        val now = current
        if (now != null && now !== new && now.alive && now.way == Way.Direct) {
            new.end()
            mailbox.close()
            return now
        }
        current = new
        return new
    }

    /** Looks that the PC has answered before this phone asked, by the path it would ask with. Through the server that saves the way there and back. */
    private val ahead = LinkedHashMap<String, ByteArray>()

    val foresaw get() = synchronized(ahead) { ahead.isNotEmpty() }

    /** The answer to [path] if it is here already. What the PC sent before that is of no use any more. */
    fun foreseen(path: String): ByteArray? = synchronized(ahead) {
        while (ahead.isNotEmpty()) {
            val (asked, body) = ahead.entries.first()
            ahead.remove(asked)
            if (asked == path) return body
        }
        null
    }

    private fun foresee(path: String, body: ByteArray) {
        synchronized(ahead) {
            // Nobody has fetched them for a while.
            if (ahead.size >= 8) ahead.clear()
            ahead[path] = body
        }
        onEvent("1")
    }

    @Volatile
    private var failure: Pair<Long, IOException>? = null

    /** Resolves once the one in use is over. */
    suspend fun over() {
        current?.takeIf { it.alive }?.gone?.await()
    }

    /** Tries every way at once and takes the first that works. If that is the server, a way straight to the PC still replaces it later. */
    private suspend fun connect(): Session {
        val secret = secret ?: throw IOException("Dieses Handy ist nicht gekoppelt.")
        val first = CompletableDeferred<Session>()
        val doors = doors
        val hasServer = web() != null
        if (!hasServer && doors.isEmpty()) throw PcAway()
        val open = AtomicInteger(if (hasServer) 1 else 0)
        var why: Throwable? = null
        fun failed(e: Throwable) {
            if (why == null || e is ApiException || e is PcAway) why = e
            if (open.decrementAndGet() == 0) first.completeExceptionally(why?.takeIf { hasServer } ?: PcAway())
        }
        open.addAndGet(doors.size)
        for (door in doors) scope.launch { runCatching { direct(secret, door) }.onSuccess { arrive(it, first) }.onFailure(::failed) }
        if (hasServer) scope.launch {
            // At home there is no need to bother the server.
            if (doors.isNotEmpty() && prefs.getBoolean("near", false)) withTimeoutOrNull(900) { runCatching { first.await() } }
            if (first.isCompleted) return@launch
            runCatching { relayed(secret) }.onSuccess { arrive(it, first) }.onFailure {
                failed(it)
                if (way == Way.Direct) mailbox.close()
            }
        }
        return try {
            withTimeout(15_000) { first.await() }
        } catch (_: TimeoutCancellationException) {
            throw PcAway()
        }
    }

    @Synchronized
    private fun arrive(session: Session, first: CompletableDeferred<Session>) {
        if (session.way == Way.Direct) prefs.edit { putBoolean("near", true) }
        if (first.complete(session)) return if (session.way == Way.Relay) prefs.edit { putBoolean("near", false) } else Unit
        val now = current
        if (session.way == Way.Direct && (now == null || !now.alive || now.way == Way.Relay)) {
            current = session
            now?.end()
            mailbox.close()
        } else {
            session.end()
            if (session.way == Way.Relay && way == Way.Direct) mailbox.close()
        }
    }

    private var searchedAt = 0L

    /** The PC has said where it can be reached, and which key its notifications are signed with. */
    private fun hear(data: String, from: Way, secret: ByteArray) {
        val json = if (data.startsWith("{\"doors\"")) runCatching { JSONObject(data) }.getOrNull() else null
        val said = json?.optJSONArray("doors")?.strings() ?: return onEvent(data)
        val vapid = json.optString("vapid")
        if (vapid.isNotEmpty() && vapid != prefs.getString("vapid", null)) {
            prefs.edit(commit = true) { putString("vapid", vapid) }
            onEvent("vapid")
        }
        val news = said.toSet() != doors.toSet()
        doors = said
        if (from != Way.Relay || (!news && System.currentTimeMillis() - searchedAt < 60_000)) return
        searchedAt = System.currentTimeMillis()
        // Somebody already has the way through the server.
        val taken = CompletableDeferred<Session>().apply { cancel() }
        for (door in said) scope.launch { runCatching { direct(secret, door) }.onSuccess { arrive(it, taken) } }
    }

    // ---- Straight to the PC

    private fun Socket.open(door: String) {
        tcpNoDelay = true
        connect(InetSocketAddress(door.substringBeforeLast(':'), door.substringAfterLast(':').toInt()), 3_000)
    }

    /** The PC has moved to other addresses. This comes with a notification, because without a server nothing else would find the phone. */
    fun learn(now: List<String>, at: Long) {
        if (!joined || at <= prefs.getLong("doorsAt", 0)) return
        doors = now
        prefs.edit { putLong("doorsAt", at) }
    }

    private suspend fun direct(secret: ByteArray, door: String): Session = withContext(Dispatchers.IO) {
        val socket = Socket()
        var session: Session? = null
        try {
            socket.open(door)
            val output = DataOutputStream(socket.getOutputStream().buffered(64 * 1024))
            val sending = Mutex()
            val mine = Session(Way.Direct, secret, { hear(it, Way.Direct, secret) }, ship = { frame ->
                withContext(Dispatchers.IO) {
                    sending.withLock {
                        output.writeInt(frame.size)
                        output.write(frame)
                        output.flush()
                    }
                }
            }, close = { runCatching { socket.close() } })
            session = mine
            scope.launch(Dispatchers.IO) {
                try {
                    val input = DataInputStream(socket.getInputStream().buffered(64 * 1024))
                    while (true) {
                        val size = input.readInt()
                        if (size !in 1..MOST) throw IOException("Bad frame")
                        mine.take(ByteArray(size).also(input::readFully))
                    }
                } catch (_: IOException) {
                    mine.end()
                }
            }
            mine.meet(4_000)
            mine
        } catch (e: Throwable) {
            session?.end() ?: runCatching { socket.close() }
            throw e
        }
    }

    // ---- Through the server

    /** What the server passes on from the PC. It is only open while it is needed. */
    private inner class Mailbox {
        private var job: Job? = null
        private var up = CompletableDeferred<Unit>()
        private val pieces = ConcurrentHashMap<Int, Array<ByteArray?>>()

        /** Where to listen, from the last time: address and key. */
        private var bell: Pair<String, String>? = null

        @Volatile
        var onFrame: (ByteArray) -> Unit = {}

        @Synchronized
        private fun start(): CompletableDeferred<Unit> {
            if (job?.isActive == true) return up
            up = CompletableDeferred()
            val mine = up
            job = scope.launch {
                var pause = 0L
                while (isActive) {
                    val old = bell
                    try {
                        val api = web() ?: throw IOException("Dieses Handy ist nicht gekoppelt.")
                        val at = old ?: api.get("sync?bell").optJSONObject("bell")?.let { it.getString("url") to it.getString("token") }
                            ?: throw IOException("Der Server hat keine Leitung frei.")
                        bell = at
                        api.listen(at.first, at.second, onOpen = {
                            pause = 0
                            // Something may have been called out while nobody was listening.
                            if (!mine.complete(Unit)) onEvent("1")
                        }, onData = ::packet)
                    } catch (e: IOException) {
                        if (e is ApiException) bell = null
                        // The key from last time does not count any more. There is a new one.
                        if (e is ApiException && old != null) continue
                        if (mine.completeExceptionally(e)) return@launch
                    }
                    delay(pause)
                    pause = (pause * 2).coerceIn(500, 15_000)
                }
            }
            return up
        }

        suspend fun open() {
            try {
                withTimeout(12_000) { start().await() }
            } catch (_: TimeoutCancellationException) {
                close()
                throw IOException("Der Server antwortet nicht.")
            } catch (e: IOException) {
                close()
                throw e
            }
        }

        @Synchronized
        fun close() {
            job?.cancel()
            job = null
            pieces.clear()
        }

        private fun packet(data: String) {
            if (!data.startsWith("{\"wire\"")) return
            val packet = runCatching { unb64(JSONObject(data).getString("wire")) }.getOrNull()?.takeIf { it.size > 1 } ?: return
            if (packet[0] == 0.toByte()) return onFrame(packet.copyOfRange(1, packet.size))
            if (packet.size < 8) return
            val (index, count) = packet[5].toInt() to packet[6].toInt()
            if (count !in 1..20 || index !in 0 until count) return
            val id = ByteBuffer.wrap(packet, 1, 4).int
            val parts = pieces.getOrPut(id) { arrayOfNulls(count) }
            if (index >= parts.size) return
            parts[index] = packet.copyOfRange(7, packet.size)
            if (parts.any { it == null }) return
            pieces.remove(id)
            onFrame(ByteArrayOutputStream().also { all -> parts.forEach { all.write(it!!) } }.toByteArray())
        }

        suspend fun send(frame: ByteArray) {
            val api = web() ?: throw IOException("Dieses Handy ist nicht gekoppelt.")
            suspend fun post(packet: ByteArray) {
                if (!api.post("sync", JSONObject().put("wire", b64(packet))).optBoolean("ok")) throw PcAway()
            }
            if (frame.size <= PIECE) return post(byteArrayOf(0) + frame)
            val id = random(4)
            val count = (frame.size + PIECE - 1) / PIECE
            for (i in 0 until count) {
                post(byteArrayOf(1) + id + byteArrayOf(i.toByte(), count.toByte()) + frame.copyOfRange(i * PIECE, minOf(frame.size, (i + 1) * PIECE)))
            }
        }
    }

    private val mailbox = Mailbox()

    private suspend fun relayed(secret: ByteArray, patience: Long = 7_000): Session {
        mailbox.open()
        val session = Session(Way.Relay, secret, { hear(it, Way.Relay, secret) }, ship = mailbox::send, close = {}, onAhead = ::foresee)
        mailbox.onFrame = session::take
        try {
            session.meet(patience)
        } catch (e: Throwable) {
            session.end()
            throw e
        }
        return session
    }

    // ---- Getting to know each other

    /**
     * Makes the key together with the PC. [code] is the half of the pairing code that the server never sees. Without one this works a single
     * time: for a phone that was paired before version 3. False when the PC does not answer, for example because it has no update yet.
     */
    suspend fun join(device: String, code: String = "", onMove: () -> Unit = {}): Boolean = opening.withLock {
        if (joined && code.isEmpty()) return true
        // An earlier try may have reached the PC without its answer coming back.
        val offered = prefs.getString("offered", null)?.takeIf { code.isEmpty() }?.let(::unb64)
        if (offered != null && settle(offered, 7_000)) return true
        val mine = Curve()
        val answer = CompletableDeferred<JSONObject>()
        mailbox.open()
        mailbox.onFrame = { frame -> if (frame[0] == KEY_ANSWER) runCatching { JSONObject(String(frame, 1, frame.size - 1)) }.onSuccess(answer::complete) }
        try {
            mailbox.send(byteArrayOf(KEY) + JSONObject().put("k", b64(mine.key)).put("d", device).apply { if (code.isNotEmpty()) put("c", 1) }.toString().toByteArray())
            val reply = withTimeoutOrNull(9_000) { answer.await() } ?: return false
            if (reply.has("e") && offered != null && settle(offered, 15_000)) return true
            if (reply.has("e") && code.isEmpty()) throw NotWanted("Dein PC kennt dieses Handy nicht mehr.")
            val secret = secretFrom(mine, reply, code)
            prefs.edit(commit = true) { putString("offered", b64(secret)) }
            onMove()
            // The first time, the chats move to the PC before it answers.
            return settle(secret, 90_000)
        } catch (_: PcAway) {
            return false
        } finally {
            if (current?.alive != true) mailbox.close()
        }
    }

    /** The secret that both sides end up with, once the PC has [reply]ed with its key. */
    private suspend fun secretFrom(mine: Curve, reply: JSONObject, code: String): ByteArray {
        if (reply.has("e")) throw NotWanted("Der Code ist abgelaufen. Hol dir von Claude einen neuen.")
        val theirs = unb64(reply.getString("k"))
        val both = mine.key + theirs
        val salt = if (code.isEmpty()) ByteArray(32) else withContext(Dispatchers.Default) {
            SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(code.toCharArray(), both, 300_000, 256)).encoded
        }
        val secret = derive(mine.with(theirs), salt, "claude-connect secret".toByteArray() + both)
        if (!MessageDigest.isEqual(unb64(reply.getString("m")), mac(authOf(secret), "key".toByteArray(), both))) {
            throw NotWanted("Der Code stimmt nicht. Prüf ihn oder hol dir von Claude einen neuen.")
        }
        return secret
    }

    /** Makes the key straight with the PC, without a server on the web. Nothing is kept unless that works. */
    suspend fun joinDirect(device: String, code: DirectCode) {
        val door = "${code.address}:${BuildConfig.PC_PORT}"
        val mine = Curve()
        val reply = withContext(Dispatchers.IO) {
            try {
                Socket().use { socket ->
                    socket.open(door)
                    socket.soTimeout = 9_000
                    val hello = byteArrayOf(KEY) + JSONObject().put("k", b64(mine.key)).put("d", device).put("c", 2).toString().toByteArray()
                    DataOutputStream(socket.getOutputStream().buffered()).run {
                        writeInt(hello.size)
                        write(hello)
                        flush()
                    }
                    val input = DataInputStream(socket.getInputStream())
                    val size = input.readInt()
                    if (size !in 2..10_000) throw IOException("Bad frame")
                    val frame = ByteArray(size).also(input::readFully)
                    if (frame[0] != KEY_ANSWER) throw IOException("Bad frame")
                    JSONObject(String(frame, 1, size - 1))
                }
            } catch (e: IOException) {
                throw NotWanted("Dein PC (${code.address}) antwortet nicht. Ist das Handy im selben WLAN wie der PC?")
            }
        }
        val secret = secretFrom(mine, reply, code.secret)
        val session = direct(secret, door)
        prefs.edit(commit = true) {
            clear()
            putString("secret", b64(secret))
            putString("doors", JSONArray(listOf(door)).toString())
        }
        current?.end()
        current = null
        use(session)
    }

    /** Keeps [secret] if the PC answers to it. */
    private suspend fun settle(secret: ByteArray, patience: Long): Boolean {
        val session = try {
            relayed(secret, patience)
        } catch (_: PcAway) {
            return false
        }
        prefs.edit(commit = true) {
            putString("secret", b64(secret))
            remove("offered")
        }
        use(session)
        return true
    }

    /** The network has changed, so whatever runs on the old one is dead. */
    fun cut() {
        current?.end()
        current = null
        failure = null
        mailbox.close()
        prefs.edit { putBoolean("near", false) }
    }

    /** Nobody needs it for now. */
    fun close() {
        val session = current ?: return mailbox.close()
        current = null
        scope.launch {
            runCatching { withTimeout(3_000) { session.bye() } }
            session.end()
            // Unless somebody needs it again already.
            if (current == null && opening.tryLock()) try {
                mailbox.close()
            } finally {
                opening.unlock()
            }
        }
    }

    companion object {
        private const val HELLO: Byte = 1
        private const val WELCOME: Byte = 2
        private const val DATA: Byte = 3
        private const val GONE: Byte = 4
        private const val KEY: Byte = 5
        private const val KEY_ANSWER: Byte = 6
        private const val MOST = 8 * 1024 * 1024
        private const val PIECE = 600_000

        fun b64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        fun unb64(text: String): ByteArray = Base64.decode(text, Base64.URL_SAFE)
        fun random(size: Int) = ByteArray(size).also { SecureRandom().nextBytes(it) }

        private fun mac(key: ByteArray, vararg parts: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256"))
            parts.forEach(::update)
            doFinal()
        }

        /** HKDF with SHA-256, one block of 32 bytes. */
        private fun derive(from: ByteArray, salt: ByteArray, info: ByteArray): ByteArray =
            mac(mac(if (salt.isEmpty()) ByteArray(32) else salt, from), info, byteArrayOf(1))

        private fun authOf(secret: ByteArray) = derive(secret, ByteArray(0), "claude-connect auth".toByteArray())
    }

    /** One half of a Diffie-Hellman exchange on the curve P-256. */
    private class Curve {
        private val pair = KeyPairGenerator.getInstance("EC").run {
            initialize(ECGenParameterSpec("secp256r1"))
            generateKeyPair()
        }
        private val public = pair.public as ECPublicKey

        /** 65 bytes: 4, x, y. */
        val key: ByteArray = byteArrayOf(4) + fixed(public.w.affineX) + fixed(public.w.affineY)

        private fun fixed(n: BigInteger): ByteArray = n.toByteArray().let { if (it.size >= 32) it.copyOfRange(it.size - 32, it.size) else ByteArray(32 - it.size) + it }

        fun with(other: ByteArray): ByteArray {
            if (other.size != 65 || other[0] != 4.toByte()) throw IOException("Bad key")
            val point = ECPoint(BigInteger(1, other.copyOfRange(1, 33)), BigInteger(1, other.copyOfRange(33, 65)))
            // Android checks that the point lies on the curve.
            val theirs = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, public.params))
            return KeyAgreement.getInstance("ECDH").run {
                init(pair.private)
                doPhase(theirs, true)
                generateSecret()
            }
        }
    }

    /** One conversation with keys of its own. [ship] brings a frame to the PC. */
    class Session(
        val way: Way, private val secret: ByteArray, private val onEvent: (String) -> Unit, private val ship: suspend (ByteArray) -> Unit, private val close: () -> Unit,
        private val onAhead: (String, ByteArray) -> Unit = { _, _ -> },
    ) {
        private val nonce = random(16)
        private val mine = Curve()
        private val met = CompletableDeferred<Unit>()
        val gone = CompletableDeferred<Unit>()
        val alive get() = met.isCompleted && !gone.isCompleted

        private lateinit var id: ByteArray
        private lateinit var seal: SecretKeySpec
        private lateinit var open: SecretKeySpec
        private var out = 0L
        private var top = 0L
        private val seen = HashSet<Long>()
        private val waits = ConcurrentHashMap<Int, CompletableDeferred<Pair<Int, ByteArray>>>()
        private val next = AtomicInteger()

        suspend fun meet(patience: Long) {
            val proof = mac(authOf(secret), "hello".toByteArray(), nonce, mine.key)
            val hello = byteArrayOf(HELLO) + nonce + mine.key + proof
            ship(hello)
            val end = System.currentTimeMillis() + patience
            while (System.currentTimeMillis() < end) {
                if (withTimeoutOrNull(minOf(6_000, patience)) { met.await() } != null) return
                if (gone.isCompleted) break
                // A packet through the server can get lost.
                if (way == Way.Relay && patience > 10_000) ship(hello)
            }
            throw PcAway()
        }

        fun take(frame: ByteArray) {
            when (frame[0]) {
                WELCOME -> welcome(frame)
                GONE -> if (alive && frame.size == 9 && frame.copyOfRange(1, 9).contentEquals(id)) end()
                DATA -> if (alive && frame.size > 34) data(frame)
            }
        }

        private fun welcome(frame: ByteArray) {
            if (met.isCompleted || frame.size != 122) return
            val (theirs, key) = frame.copyOfRange(1, 17) to frame.copyOfRange(17, 82)
            val name = frame.copyOfRange(82, 90)
            if (!MessageDigest.isEqual(frame.copyOfRange(90, 122), mac(authOf(secret), "welcome".toByteArray(), nonce, mine.key, theirs, key, name))) return
            val from = secret + mine.with(key)
            val salt = nonce + theirs
            id = name
            seal = SecretKeySpec(derive(from, salt, "p2c".toByteArray()), "AES")
            open = SecretKeySpec(derive(from, salt, "c2p".toByteArray()), "AES")
            met.complete(Unit)
        }

        private fun cipher(mode: Int, key: SecretKeySpec, front: ByteArray) = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, key, GCMParameterSpec(128, ByteArray(4) + front.copyOfRange(9, 17)))
            updateAAD(front)
        }

        private fun data(frame: ByteArray) {
            val front = frame.copyOfRange(0, 17)
            if (!front.copyOfRange(1, 9).contentEquals(id)) return
            val count = ByteBuffer.wrap(front, 9, 8).long
            val plain = synchronized(seen) {
                if (count <= top - WINDOW || count in seen) return
                val plain = runCatching { cipher(Cipher.DECRYPT_MODE, open, front).doFinal(frame, 17, frame.size - 17) }.getOrNull() ?: return
                top = maxOf(top, count)
                seen += count
                if (seen.size > WINDOW * 2) seen.removeAll { it <= top - WINDOW }
                plain
            }
            val size = ByteBuffer.wrap(plain, 0, 2).short.toInt() and 0xffff
            val head = runCatching { JSONObject(String(plain, 2, size)) }.getOrNull() ?: return
            val body = plain.copyOfRange(2 + size, plain.size).let { if (head.optInt("z") == 1) inflate(it) else it }
            if (head.has("n")) onAhead(head.getString("n"), body)
            if (head.has("e")) onEvent(head.getString("e"))
            waits.remove(head.optInt("i"))?.complete(head.optInt("s") to body)
        }

        private fun inflate(small: ByteArray): ByteArray {
            val inflater = Inflater(true).apply { setInput(small) }
            val all = ByteArrayOutputStream(small.size * 4)
            val part = ByteArray(64 * 1024)
            try {
                while (!inflater.finished() && all.size() < MOST * 4) {
                    val n = inflater.inflate(part)
                    if (n == 0 && inflater.needsInput()) break
                    all.write(part, 0, n)
                }
            } finally {
                inflater.end()
            }
            return all.toByteArray()
        }

        private fun pack(head: JSONObject, body: ByteArray): ByteArray {
            val name = head.toString().toByteArray()
            val front = ByteBuffer.allocate(17).put(DATA).put(id).putLong(synchronized(this) { ++out }).array()
            val plain = ByteBuffer.allocate(2 + name.size + body.size).putShort(name.size.toShort()).put(name).put(body).array()
            return front + cipher(Cipher.ENCRYPT_MODE, seal, front).doFinal(plain)
        }

        suspend fun call(method: String, path: String, body: ByteArray?, type: String?, patience: Long): Pair<Int, ByteArray> {
            val i = next.incrementAndGet()
            val answer = CompletableDeferred<Pair<Int, ByteArray>>()
            waits[i] = answer
            try {
                return withTimeout(patience) {
                    ship(pack(JSONObject().put("i", i).put("m", method).put("p", path).put("t", type).put("f", 1), body ?: ByteArray(0)))
                    answer.await()
                }
            } catch (_: TimeoutCancellationException) {
                throw IOException("Dein PC antwortet nicht.")
            } finally {
                waits.remove(i)
            }
        }

        suspend fun bye() = ship(pack(JSONObject().put("bye", 1), ByteArray(0)))

        fun end() {
            if (!gone.complete(Unit)) return
            close()
            for (wait in waits.values) wait.completeExceptionally(IOException("Die Verbindung zum PC ist weg."))
            waits.clear()
        }

        private companion object {
            const val WINDOW = 2000
        }
    }
}
