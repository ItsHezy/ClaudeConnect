package me.hezy.connect

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.core.content.edit
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush

/** Single source of truth: the chats, their cached messages, unsent messages and the pairing. */
class Repo(private val context: Context) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val prefs = context.getSharedPreferences("connect", Context.MODE_PRIVATE)
    private val optionPrefs = context.getSharedPreferences("options", Context.MODE_PRIVATE)
    private val index = File(context.filesDir, "chats.json")
    private val talkDir = File(context.filesDir, "chats")
    private val eventDir = File(context.filesDir, "events")
    private val asideDir = File(context.filesDir, "asides")
    private val syncLock = Mutex()
    private val saveLock = Mutex()
    private val _state = MutableStateFlow(load())
    val state: StateFlow<AppState> = _state

    val files = FileStore(context, ::api)

    /** Files from the PC that are on the phone or on their way. */
    val downloads = Downloads(context, this)

    /** The browser of the Claude app on the PC. */
    val browser = PcBrowser(this)

    /** Files that already reached the server, in this run of the app. */
    private val uploaded = HashSet<String>()

    /** What the files hold. Only touched under [saveLock]. */
    private var saved = _state.value

    /** True while the app is on screen. */
    @Volatile
    var visible = false
        set(on) {
            if (on && !field) visibleSince = SystemClock.elapsedRealtime()
            field = on
            if (!on && waiting) SendJob.plan(context)
            if (!on) rest()
        }

    private var resting: Job? = null

    /** Closes the line to the PC once nobody has needed it for a while. */
    @Synchronized
    private fun rest() {
        resting?.cancel()
        resting = scope.launch {
            delay(30_000)
            if (!visible && !downloads.busy) wire.close()
        }
    }

    /** The encrypted line to the PC. */
    val wire = Wire(prefs, scope, ::web, ::heard)

    @Volatile
    private var visibleSince = 0L

    /** Whether something the user sent has not reached the server yet. */
    val waiting get() = _state.value.talks.values.any { it.outbox.isNotEmpty() }

    /** The chat the user is looking at needs no notification. */
    fun isOnScreen(chat: String) = visible && _state.value.current == chat

    /** Set once the server knows where to push to, in this run of the app. */
    @Volatile
    private var pushReady = false
    private var pushTries = 0

    /** Whoever has the chats: the PC once this phone has joined it, and the server on the web before that. */
    private fun api(): Api? = api(wire.takeIf { it.joined })

    /** The server on the web, wherever the chats are. */
    private fun web(): Api? = api(null)

    private fun api(over: Wire?): Api? {
        // What goes over the line to the PC needs no address on the web, and most people have none.
        val url = prefs.getString("url", null) ?: return over?.let { Api("", null, it) }
        return Api(url, prefs.getString("token", null) ?: return null, over)
    }

    /** Whether there is one on the web that helps when phone and PC are in different networks. */
    val hasServer get() = prefs.contains("url")

    private val isPaired get() = prefs.contains("token") || prefs.contains("secret")

    private val device = "${Build.MANUFACTURER.replaceFirstChar(Char::uppercase)} ${Build.MODEL}"

    private fun talkFile(id: String) = File(talkDir, "$id.json")

    private fun load(): AppState {
        // Version 1.1 and older kept a single chat here. The server has those messages.
        File(context.filesDir, "chat.json").delete()
        val options = runCatching { Options.from(JSONObject(optionPrefs.getString("all", null) ?: "{}")) }.getOrDefault(Options())
        if (!isPaired) return AppState(options = options)
        val json = runCatching { JSONObject(index.readText()) }.getOrNull() ?: return AppState(paired = true, options = options)
        val chats = runCatching { json.optJSONArray("chats").map(Chat::from) }.getOrDefault(emptyList())
        // An older version may have saved messages without parts it did not know. The server has them in full.
        val updated = prefs.getInt("version", 0) != BuildConfig.VERSION_CODE
        if (updated) prefs.edit { putInt("version", BuildConfig.VERSION_CODE) }
        val talks = talkDir.listFiles { f -> f.extension == "json" }.orEmpty().mapNotNull { f ->
            runCatching {
                val talk = JSONObject(f.readText())
                val messages = if (updated) emptyList() else talk.getJSONArray("messages").map(Message::from)
                val outbox = talk.getJSONArray("outbox").map(Message::from)
                if (updated && outbox.isEmpty()) f.delete()
                f.nameWithoutExtension to Talk(messages, outbox)
            }.getOrNull()
        }
        val current = if (json.isNull("current")) null else json.optString("current").ifEmpty { null }
        // Only the chat on screen has to be there at once. The others are read when they are opened.
        if (updated) eventDir.deleteRecursively()
        val about = runCatching { prefs.getString("about", null)?.let { About.from(JSONObject(it)) } }.getOrNull()
        val picks = runCatching {
            val p = JSONObject(prefs.getString("picks", null) ?: "{}")
            Picks(p.optJSONObject("folder")?.let(Place::from), p.optString("model"), p.optString("effort"), p.optString("mode"))
        }.getOrDefault(Picks())
        return AppState(
            paired = true, chats = chats, talks = talks.toMap(), current = current, about = about, picks = picks, options = options,
            events = if (current == null) emptyMap() else mapOf(current to storedEvents(current)), asides = storedAsides(),
        )
    }

    private fun storedEvents(chat: String): List<Event> =
        runCatching { JSONArray(File(eventDir, "$chat.json").readText()).map(Event::from) }.getOrDefault(emptyList())

    private fun storedAsides(): Map<String, List<Aside>> = asideDir.listFiles { f -> f.extension == "json" }.orEmpty().mapNotNull { f ->
        runCatching { f.nameWithoutExtension to JSONArray(f.readText()).map(Aside::from) }.getOrNull()
    }.toMap()

    /** Puts what a chat last showed on the phone's storage, so it is there at once the next time. */
    private suspend fun keepEvents() = withContext(Dispatchers.IO) {
        eventDir.mkdirs()
        for ((id, events) in _state.value.events) {
            if (events.isEmpty() || keptEvents[id] == events.last().n) continue
            File(eventDir, "$id.json").replaceWith(events.toJson(Event::toJson).toString())
            keptEvents[id] = events.last().n
        }
        eventDir.listFiles().orEmpty().sortedByDescending { it.lastModified() }.drop(12).forEach { it.delete() }
    }

    /** The newest event in each file. */
    private val keptEvents = ConcurrentHashMap<String, Int>()

    /** Writes what changed since the last time. */
    private suspend fun save() = saveLock.withLock {
        withContext(Dispatchers.IO) {
            val now = _state.value
            val before = saved
            fun chatsOf(s: AppState) = s.chats.map { it.copy(presence = Presence.Away, asks = emptyList()) }
            talkDir.mkdirs()
            for ((id, talk) in now.talks) {
                if (talk === before.talks[id]) continue
                talkFile(id).replaceWith(
                    JSONObject().put("messages", talk.messages.toJson(Message::toJson)).put("outbox", talk.outbox.toJson(Message::toJson)).toString(),
                )
            }
            for (id in before.talks.keys - now.talks.keys) talkFile(id).delete()
            if (now.current != before.current || chatsOf(now) != chatsOf(before)) {
                index.replaceWith(JSONObject().put("chats", chatsOf(now).toJson(Chat::toJson)).put("current", now.current ?: "").toString())
            }
            saved = now
        }
    }

    /** Write then rename, so a crash cannot leave half a file. */
    private fun File.replaceWith(json: String) {
        val next = File(parentFile, "$name.new")
        next.writeText(json)
        next.renameTo(this)
    }

    /** The server on the web that this phone was paired through last. */
    val lastServer get() = prefs.getString("url", null) ?: optionPrefs.getString("server", null) ?: BuildConfig.SERVER_URL

    /** With a code that says where the PC is. */
    suspend fun pair(code: DirectCode) {
        wire.joinDirect(device, code)
        begin()
    }

    /** Through a server on the web. */
    suspend fun pair(url: String, code: String) {
        val base = url.trim().trimEnd('/')
        if (!base.startsWith("https://") && !BuildConfig.ALLOW_HTTP) throw IOException("Die Serveradresse muss mit https:// anfangen")
        // The server only gets to know the first half of a new code. The second one is between this phone and the PC.
        val (known, own) = if (code.length > 8) code.take(6) to code.drop(6) else code to ""
        val reply = Api(base, null).post("pair/finish", JSONObject().put("code", known).put("device", device), once = true)
        prefs.edit(commit = true) {
            clear()
            putString("url", base)
            putString("token", reply.getString("token"))
            // A server that has no key of its own leaves that to the PC.
            reply.optString("vapid").ifEmpty { null }?.let { putString("vapid", it) }
        }
        wire.cut()
        if (own.isNotEmpty()) try {
            if (!wire.join(device, own)) throw NotWanted("Dein PC antwortet nicht. Lass ihn an und hol dir von Claude einen neuen Code.")
        } catch (e: IOException) {
            prefs.edit(commit = true) { clear() }
            throw e
        }
        begin()
    }

    /** The phone has just been paired. */
    private suspend fun begin() {
        syncLock.withLock {
            pushReady = false
            _state.value = AppState(paired = true, options = _state.value.options)
            bell = null
            save()
        }
        sync()
    }

    /** Asks Google Play services for a push address. The answer arrives in [ConnectPushService]. */
    fun registerPush() {
        val vapid = prefs.getString("vapid", null) ?: return
        runCatching {
            UnifiedPush.saveDistributor(context, context.packageName)
            UnifiedPush.register(context, vapid = vapid)
        }.onFailure { pushFailed() }
    }

    /** Play services sometimes never answers, for example on a phone that just booted. */
    suspend fun keepPushAlive() {
        while (!pushReady) {
            registerPush()
            delay(10_000)
            // Counted across visits, so short looks at the app still end in a warning.
            if (!pushReady && ++pushTries >= 2) pushFailed()
        }
    }

    fun pushFailed() = _state.update { it.copy(pushFailed = true) }

    suspend fun savePushAddress(endpoint: String, p256dh: String, auth: String) {
        val api = api() ?: return
        try {
            api.post("push", JSONObject().put("endpoint", endpoint).put("p256dh", p256dh).put("auth", auth))
            pushReady = true
            _state.update { it.copy(pushFailed = false) }
        } catch (e: IOException) {
            pushFailed()
        }
    }

    /** Null shows the start of a new chat. */
    fun open(chat: String?) {
        if (chat != null && !Chat.ID.matches(chat)) return
        _state.update { it.copy(current = chat, writing = null) }
        scope.launch {
            // What it showed last time bridges the moment until the server answers.
            if (chat != null && _state.value.events[chat].isNullOrEmpty()) {
                val stored = withContext(Dispatchers.IO) { storedEvents(chat) }
                if (stored.isNotEmpty()) _state.update { s -> if (s.events[chat].isNullOrEmpty()) s.copy(events = s.events + (chat to stored)) else s }
            }
            sync(chat)
        }
        scope.launch {
            save()
            keepEvents()
        }
    }

    fun setOptions(change: (Options) -> Options) {
        val next = _state.updateAndGet { it.copy(options = change(it.options)) }.options
        optionPrefs.edit { putString("all", next.toJson().toString()) }
    }

    fun mute(chat: String, on: Boolean) = setOptions { it.copy(muted = if (on) it.muted + chat else it.muted - chat) }

    // ---- Staying up to date

    /** Counts what the server has called out, so nobody misses one that comes while they are busy. */
    private val rings = MutableStateFlow(0)

    /** The app hears of news at once. Otherwise it has to ask every few seconds. */
    @Volatile
    private var hears = false

    /** When the server last called out anything. */
    @Volatile
    private var heardAt = 0L

    /** Changes when the line has to be opened anew. */
    private val lines = MutableStateFlow(0)

    /** The PC has not reported for a while, although it should because the app is open. */
    @Volatile
    private var pcGone = false

    /** Where to listen: address and key. */
    @Volatile
    private var bell: Pair<String, String>? = null

    /** Keeps the chat on screen and the list up to date while the app is open. */
    suspend fun follow() = coroutineScope {
        launch { watchNetwork() }
        launch { if (!wire.joined) moveIn() }
        launch { lines.collectLatest { if (wire.joined) hold() else listen() } }
        launch {
            // The rest of the text comes with the next event. If that never happens, half a sentence must not stay forever.
            state.map { it.writing }.distinctUntilChanged().collectLatest {
                if (it == null) return@collectLatest
                delay(20_000)
                _state.update { s -> s.copy(writing = null) }
            }
        }
        var opened: String? = null
        var empty = 0
        var failed = 0
        try {
            while (true) {
                val heard = rings.value
                val slow = launch {
                    delay(4_000)
                    if (!uploading) _state.update { if (it.link == Link.Online) it.copy(link = Link.Connecting) else it }
                }
                if (sync()) failed = 0 else failed++
                slow.cancel()
                val now = state.value
                // Someone who has just opened a chat waits for the PC to send it.
                if (now.current != opened) empty = 0
                opened = now.current
                val waits = opened != null && now.events[opened].isNullOrEmpty() && empty++ < 10
                val pause = when {
                    failed > 0 -> (500L shl failed.coerceAtMost(5)).coerceAtMost(10_000)
                    waits -> 900L
                    pcGone -> if (wire.joined) 8_000L else 4_000L
                    // Through the server every look costs something, and news come by themselves.
                    hears -> if (wire.way == Wire.Way.Relay) 25_000L else 10_000L
                    now.chat(opened)?.presence == Presence.Busy -> 2_000L
                    else -> 3_000L
                }
                withTimeoutOrNull(pause) { rings.first { it != heard } }
                // Several at once need only one look.
                delay(40)
            }
        } finally {
            scope.launch { keepEvents() }
        }
    }

    /**
     * Android says at once when the phone changes between Wi-Fi and mobile data or has nothing at all. What is under way on the old network
     * would only end after a long wait, so it is cut off and starts again on the new one.
     */
    private suspend fun watchNetwork() {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        var last: Network? = null
        var first = true
        callbackFlow {
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    trySend(network)
                }

                override fun onLost(network: Network) {
                    trySend(null)
                }
            }
            if (manager.activeNetwork == null) trySend(null)
            manager.registerDefaultNetworkCallback(callback)
            awaitClose { manager.unregisterNetworkCallback(callback) }
        }.collect { now ->
            val moved = !first && now != last
            first = false
            last = now
            _state.update { if (now == null) it.copy(online = false, link = Link.Offline) else it.copy(online = true) }
            if (!moved) return@collect
            wire.cut()
            Api.cut()
            if (now == null) return@collect
            lines.update { it + 1 }
            rings.update { it + 1 }
        }
    }

    /** A phone that was paired before version 3 makes a key with its PC. The first time, all chats move there from the server. */
    private suspend fun moveIn() {
        while (!wire.joined && prefs.contains("token")) {
            try {
                if (wire.join(device) { _state.update { it.copy(notice = "Deine Chats ziehen gerade auf deinen PC um…") } }) {
                    syncLock.withLock { tag = "" }
                    _state.update { it.copy(notice = "Deine Chats liegen jetzt nur noch auf deinem PC und deinem Handy, verschlüsselt.") }
                    lines.update { it + 1 }
                    rings.update { it + 1 }
                    return
                }
            } catch (e: NotWanted) {
                return syncLock.withLock { forget("Dein PC kennt dieses Handy nicht mehr. Hol dir von Claude einen neuen Code.") }
            } catch (_: IOException) {
                _state.update { if (it.notice?.startsWith("Deine Chats ziehen") == true) it.copy(notice = null) else it }
            }
            // The PC is off, or has not got its update yet. Until then everything goes on as before.
            delay(60_000)
        }
    }

    /** Keeps the line to the PC open. */
    private suspend fun hold() {
        var pause = 0L
        while (true) {
            val since = SystemClock.elapsedRealtime()
            try {
                wire.session()
                hears = true
                _state.update { it.copy(joined = true) }
                rings.update { it + 1 }
                wire.over()
            } catch (_: IOException) {
                // The next look says what is wrong.
            } finally {
                if (hears) rings.update { it + 1 }
                hears = false
            }
            _state.update { it.copy(joined = false) }
            if (SystemClock.elapsedRealtime() - since > 20_000) pause = 0
            delay(pause)
            pause = (pause * 2).coerceIn(500, 15_000)
        }
    }

    private suspend fun listen() {
        // The first new try comes at once, because most of the time only this one connection is gone. Not when that happens over and over.
        var pause = 0L
        while (true) {
            var known = false
            var since = 0L
            try {
                val api = api() ?: return
                val at = bell ?: api.get("sync?bell").optJSONObject("bell")?.let { it.getString("url") to it.getString("token") }
                known = true
                if (at != null) {
                    bell = at
                    api.listen(at.first, at.second, onOpen = {
                        since = SystemClock.elapsedRealtime()
                        heardAt = since
                        hears = true
                        rings.update { it + 1 }
                    }, onData = ::heard)
                }
            } catch (e: IOException) {
                // Another key, for example after pairing again.
                if (e is ApiException && known) bell = null
            } finally {
                // From here on the app has to ask by itself, and not only at the end of a long pause.
                if (hears) rings.update { it + 1 }
                hears = false
            }
            if (since > 0 && SystemClock.elapsedRealtime() - since > 5_000) pause = 0
            delay(pause)
            pause = (pause * 2).coerceIn(500, 15_000)
        }
    }

    /**
     * The server says that it has called out an echo after [asked]. If it does not arrive, the line is dead without anyone having noticed,
     * for example because the network in between forgot about it.
     */
    private suspend fun prove(asked: Long) {
        val line = lines.value
        delay(4_000)
        if (hears && heardAt < asked) lines.compareAndSet(line, line + 1)
    }

    private fun heard(data: String) {
        heardAt = SystemClock.elapsedRealtime()
        if (data == "echo") return
        if (data == "vapid") {
            pushReady = false
            return registerPush()
        }
        if (!data.startsWith("{")) return rings.update { it + 1 }
        val json = runCatching { JSONObject(data) }.getOrNull() ?: return
        json.optJSONObject("view")?.let { return browser.heard(it) }
        val (chat, text) = runCatching { json.getString("chat") to json.getString("text") }.getOrNull() ?: return
        _state.update { s ->
            // The finished text may have been faster.
            val done = s.events[chat]?.lastOrNull { it.kind == "text" }?.text
            if (s.current != chat || done != null && done.startsWith(text.take(400))) s else s.copy(writing = Writing(chat, text))
        }
    }

    /** Taps and keys for the browser of the PC. They go straight through. */
    suspend fun touch(look: JSONObject) {
        (api() ?: throw IOException("Dieses Handy ist nicht gekoppelt.")).post("sync", JSONObject().put("look", look))
    }

    /** Tells the user something. */
    fun say(notice: String) = _state.update { it.copy(notice = notice) }

    // ---- Orders for the PC

    /** The PC or the server said no. The message is for the user. */
    class Refused(message: String) : IOException(message)

    /** Gives the PC an order and waits for its answer. */
    private suspend fun order(kind: String, args: JSONObject = JSONObject(), patience: Long = 45_000): JSONObject {
        val heard = rings.value
        return answerTo(give(kind, args), heard, patience)
    }

    /** Returns the order's id. */
    private suspend fun give(kind: String, args: JSONObject): String {
        val api = api() ?: throw Refused("Dieses Handy ist nicht gekoppelt.")
        val id = UUID.randomUUID().toString()
        try {
            api.post("sync", args.put("id", id).put("kind", kind))
        } catch (e: ApiException) {
            throw Refused(if (e.message == "order is unknown") "Das kann dein PC noch nicht. Der Dienst dort ist älter als diese App." else e.message ?: "Das hat nicht geklappt.")
        }
        return id
    }

    /** [before] is what [rings] said before the order went out. */
    private suspend fun answerTo(id: String, before: Int, patience: Long = 45_000): JSONObject {
        val start = System.currentTimeMillis()
        val end = start + patience
        var heard = before
        while (System.currentTimeMillis() < end) {
            withTimeoutOrNull(if (hears) 2_000 else 700) { rings.first { it != heard } }
            heard = rings.value
            // One lost answer on the way is no reason to give up.
            val reply = runCatching { api()?.get("sync?order=$id") }.getOrNull() ?: continue
            if (!reply.optBoolean("done")) {
                // While the app is open, a PC that is there takes an order within moments.
                if (visible && !reply.optBoolean("taken", true) && System.currentTimeMillis() - start > (if (pcGone) 6_000 else 15_000)) break
                continue
            }
            if (reply.optBoolean("ok")) return reply.optJSONObject("result") ?: JSONObject()
            throw Refused(reply.optString("error").ifEmpty { "Das hat nicht geklappt." })
        }
        // What the user was told did not happen must not happen later.
        scope.launch { runCatching { api()?.post("sync", JSONObject().put("id", id).put("kind", "drop")) } }
        throw Refused("Dein PC antwortet nicht. Ist er an und mit dem Internet verbunden?")
    }

    fun reason(e: IOException) = if (e is Refused || e is PcAway) e.message!! else "Der Server ist gerade nicht erreichbar."

    /** Runs an order and shows the user why it failed. */
    private suspend fun tried(kind: String, args: JSONObject): Boolean = try {
        order(kind, args)
        true
    } catch (e: IOException) {
        _state.update { it.copy(notice = reason(e)) }
        false
    }

    /** What the menus show. Failing is fine, because the last answer is kept. */
    suspend fun loadAbout() {
        val json = runCatching { order("about") }.getOrElse { if (it is CancellationException) throw it else return }
        val about = runCatching { About.from(json) }.getOrNull()?.takeIf { it.models.isNotEmpty() } ?: return
        prefs.edit { putString("about", json.toString()) }
        _state.update { it.copy(about = about) }
    }

    /** What a subagent has done so far, and whether there was more before it. */
    suspend fun agent(chat: String, agent: String) = order("agent", JSONObject().put("chat", chat).put("agent", agent)).let { json ->
        json.optJSONArray("events").map(Event::from) to json.optBoolean("more")
    }

    /** The end of what a command in the background has written. */
    suspend fun output(chat: String, task: String): String = order("output", JSONObject().put("chat", chat).put("task", task)).optString("text")

    /** Finds [words] in everything that was said, in all chats. */
    suspend fun search(words: String): Found = Found.from(order("search", JSONObject().put("q", words)))

    /** When the phone speaks up about what was started at the PC: "away", "always" or "never". */
    suspend fun tellWhen(done: String) = tried("prefs", JSONObject().put("done", done))

    /** What the PC says about itself, and how many milliseconds a round trip took: to where the chats are, and until the PC has answered. */
    suspend fun health(): Triple<Health, Long, Long> {
        // The first one may have to connect, which would not be a fair number.
        api()?.get(if (wire.joined) "status" else "sync?bell")
        val t0 = System.nanoTime()
        api()?.get("sync?order=${UUID.randomUUID()}")
        val t1 = System.nanoTime()
        val health = Health.from(order("health"))
        return Triple(health, (t1 - t0) / 1_000_000, (System.nanoTime() - t1) / 1_000_000)
    }

    suspend fun usage() = Usage.from(order("usage"))
    suspend fun filling(chat: String) = Filling.from(order("context", JSONObject().put("chat", chat)))
    suspend fun folders(path: String) = Listing.from(order("folders", JSONObject().put("path", path)))

    /** A folder of the PC with its files. An empty [path] is where the chat works. */
    suspend fun shelf(chat: String, path: String) = Shelf.from(order("files", JSONObject().put("chat", chat).put("path", path)))

    /** What a file on the PC looks like now, and how big the parts are in which it comes. */
    suspend fun offer(chat: String, path: String) = order("file", JSONObject().put("chat", chat).put("path", path)).let { PcFile.from(it) to it.getInt("part") }

    /** Part [n] of a file, or null when the file has changed on the PC since [offer]. */
    suspend fun part(file: PcFile, n: Int): ByteArray? {
        val heard = rings.value
        val id = give("part", JSONObject().put("path", file.path).put("size", file.size).put("was", file.at).put("n", n))
        // Uploading it takes the PC a while on a slow line.
        if (answerTo(id, heard, 100_000).optBoolean("changed")) return null
        return (api() ?: throw Refused("Dieses Handy ist nicht gekoppelt.")).part(id)
    }

    suspend fun makeFolder(path: String, name: String) = Place.from(order("mkdir", JSONObject().put("path", path).put("name", name)))

    fun pick(change: (Picks) -> Picks) {
        val next = _state.updateAndGet { it.copy(picks = change(it.picks)) }.picks
        prefs.edit {
            putString("picks", JSONObject().put("folder", next.folder?.toJson()).put("model", next.model).put("effort", next.effort).put("mode", next.mode).toString())
        }
    }

    /** Opens a new chat in the background of the PC and sends its first text. */
    suspend fun start(folder: Place, model: String, effort: String, mode: String, text: String, picked: List<Uri>) {
        val chat = "pocket_${UUID.randomUUID()}"
        val now = System.currentTimeMillis()
        val title = text.trim().replace(Regex("""\s+"""), " ").take(80).ifEmpty { "Neuer Chat" }
        val before = _state.value
        val info = Info(model, effort, mode, folder.path, "", own = true, here = true, used = 0, max = before.about?.models?.find { it.id == model }?.window ?: 0)
        val fresh = Chat(chat, title, folder.name, now, false, Presence.Busy, null, 0, 0, 0, hidden = false, live = true, info = info)
        opening[chat] = fresh
        _state.update { it.copy(chats = listOf(fresh) + it.chats, current = chat, returned = null) }
        val failed = try {
            val heard = rings.value
            val order = give(
                "new", JSONObject().put("chat", chat).put("title", title).put("project", folder.name).put("folder", folder.path).put("trust", true)
                    .put("model", model).put("effort", effort).put("mode", mode),
            )
            // The server knows the chat now, so its text need not wait for the PC.
            scope.launch { watch(chat) }
            send(chat, text, picked)
            answerTo(order, heard)
            null
        } catch (e: IOException) {
            e
        }
        opening.remove(chat)
        if (failed != null) {
            _state.update { s ->
                s.copy(
                    notice = reason(failed), returned = text, current = s.current.takeIf { it != chat }, chats = s.chats.filterNot { it.id == chat },
                    talks = s.talks - chat,
                )
            }
        } else sync(chat)
    }

    /** Chats that are being opened. The server's list may not have them yet. */
    private val opening = ConcurrentHashMap<String, Chat>()

    /** Settings that are still on their way to the PC, by chat. */
    private val setting = ConcurrentHashMap<String, (Info) -> Info>()

    suspend fun setUp(chat: String, model: String? = null, effort: String? = null, mode: String? = null) {
        val change = { i: Info -> i.copy(model = model ?: i.model, effort = effort ?: i.effort, mode = mode ?: i.mode) }
        val before = _state.value.chat(chat)?.info ?: return
        setting[chat] = change
        _state.update { s -> s.withChat(chat) { it.copy(info = it.info?.let(change)) } }
        val args = JSONObject().put("chat", chat)
        model?.let { args.put("model", it) }
        effort?.let { args.put("effort", it) }
        mode?.let { args.put("mode", it) }
        val done = tried("set", args)
        // The list may be a moment behind the PC's answer.
        if (done) delay(4_000)
        setting.remove(chat, change)
        if (!done) _state.update { s -> s.withChat(chat) { it.copy(info = before) } }
    }

    /** Stops what Claude is doing right now. */
    suspend fun stop(chat: String) {
        // In a chat that is open on the PC only words reach Claude.
        _state.update { it.copy(writing = null) }
        if (_state.value.chat(chat)?.info?.here == false) send(chat, "Stopp. Mach nichts weiter, bis ich wieder schreibe.")
        else tried("stop", JSONObject().put("chat", chat))
    }

    suspend fun stopTask(chat: String, task: String) = tried("stop", JSONObject().put("chat", chat).put("task", task))

    suspend fun rename(chat: String, title: String) {
        if (tried("rename", JSONObject().put("chat", chat).put("title", title))) _state.update { s -> s.withChat(chat) { it.copy(title = title) } }
    }

    suspend fun archive(chat: String) {
        if (!tried("archive", JSONObject().put("chat", chat))) return
        _state.update { s -> s.copy(chats = s.chats.filterNot { it.id == chat }, current = s.current.takeIf { it != chat }) }
    }

    // ---- Side chats

    /** Asks something beside a chat. Claude answers with all that is in the chat, which itself does not notice. [again]: the question this one repeats. */
    fun aside(chat: String, question: String, again: String? = null) {
        val mine = Aside(UUID.randomUUID().toString(), question.trim().take(4000).ifEmpty { return }, System.currentTimeMillis())
        val before = _state.getAndUpdate { it.withAsides(chat) { all -> all.filter { a -> a.id != again }.takeLast(29) + mine } }.asides[chat].orEmpty()
        // Every question stands alone for the PC, so it gets what was said here before. The newest matters most.
        var room = 12_000
        val history = before.filter { it.answer != null }.takeLast(10).asReversed().takeWhile { a ->
            room -= a.question.length + a.answer!!.length.coerceAtMost(4000)
            room > 0
        }.asReversed()
        scope.launch {
            val done = try {
                val args = JSONObject().put("chat", chat).put("text", mine.question)
                    .put("history", history.toJson { JSONObject().put("question", it.question).put("response", it.answer!!.take(4000)) })
                order("btw", args, 170_000).optString("text").let { if (it.isBlank()) mine.copy(problem = "Claude hat nichts geantwortet.") else mine.copy(answer = it) }
            } catch (e: IOException) {
                mine.copy(problem = reason(e))
            }
            _state.update { it.withAsides(chat) { all -> all.map { a -> if (a.id == mine.id) done else a } } }
            saveAsides(chat)
        }
        scope.launch { saveAsides(chat) }
    }

    fun dropAsides(chat: String) {
        _state.update { it.copy(asides = it.asides - chat) }
        scope.launch { saveAsides(chat) }
    }

    private suspend fun saveAsides(chat: String) = saveLock.withLock {
        withContext(Dispatchers.IO) {
            val all = _state.value.asides[chat].orEmpty()
            val file = File(asideDir, "$chat.json")
            if (all.isEmpty()) {
                file.delete()
                return@withContext
            }
            asideDir.mkdirs()
            file.replaceWith(all.toJson(Aside::toJson).toString())
            asideDir.listFiles().orEmpty().sortedByDescending { it.lastModified() }.drop(20).forEach { it.delete() }
        }
    }

    // ---- Texts

    /** One message per picked file. The text goes with the first. */
    suspend fun send(chat: String, text: String, picked: List<Uri> = emptyList()): Boolean {
        val attached = picked.mapNotNull { uri ->
            runCatching { files.import(uri) }.onFailure { e ->
                _state.update { it.copy(notice = e.message ?: "Diese Datei lässt sich nicht öffnen.") }
            }.getOrNull()
        }
        fun message(text: String, file: Attachment?) =
            Message(0, false, text.trim(), System.currentTimeMillis(), UUID.randomUUID().toString(), file)
        val messages = when {
            attached.isNotEmpty() -> attached.mapIndexed { i, file -> message(if (i == 0) text else "", file) }
            text.isNotBlank() -> listOf(message(text, null))
            else -> return false
        }
        _state.update { s -> s.withTalk(chat) { it.copy(outbox = it.outbox + messages) } }
        // At the same time: the text is safe on the phone, and still on its way at once.
        scope.launch { save() }
        val reached = sync(chat)
        if (!reached) SendJob.plan(context)
        // As in Claude Code on the PC: what you type reaches Claude while it works. What it does for someone at the PC is only cut off on purpose.
        val now = _state.value
        if (reached && now.options.interrupt && now.chat(chat)?.presence == Presence.Busy && now.chat(chat)?.info?.pc != true) sendNow(chat)
        return reached
    }

    /** Chats whose side panel or commands are on screen. Only then the PC puts them together. */
    private val panelsWanted = ConcurrentHashMap.newKeySet<String>()

    fun wantPanel(chat: String, on: Boolean) {
        if (on && panelsWanted.add(chat)) scope.launch { sync(chat) } else if (!on) panelsWanted.remove(chat)
    }

    /** Asks the PC to send everything Claude does in this chat. */
    private suspend fun watch(chat: String) {
        try {
            api()?.post("chat", JSONObject().put("chat", chat).put("live", true))
            _state.update { s -> s.withChat(chat) { it.copy(live = true) } }
        } catch (_: IOException) {
            // The next sync tries again.
        }
    }

    /** Answers that are still on their way to the server, by prompt. */
    private val answered = ConcurrentHashMap<String, Boolean>()

    /** Allows or denies a prompt, or answers a question with [picked]. [always]: Claude need not ask for the same again. Returns false when the server was not reached. */
    suspend fun answer(chat: String, ask: String, allow: Boolean, picked: Map<String, String>? = null, always: Boolean = false): Boolean {
        fun mark(allowed: Boolean?) = _state.update { s ->
            s.withChat(chat) { c -> c.copy(asks = c.asks.map { if (it.id == ask) it.copy(allowed = allowed) else it }) }
        }
        // A second tap must not turn the first one around.
        if (answered.putIfAbsent(ask, allow) != null) return true
        mark(allow)
        try {
            val api = api() ?: return false
            val body = JSONObject().put("chat", chat).put("id", ask)
            if (picked != null) body.put("answers", JSONObject(picked)) else body.put("allow", allow).put("always", always)
            mark(api.post("ask", body).getString("answer") != "deny")
        } catch (e: ApiException) {
            if (e.status != 409) return unanswered(::mark)
            // After a lost answer it was most likely this phone that answered.
            if (!e.again) _state.update { it.copy(notice = "Das wurde am PC schon beantwortet.") }
        } catch (_: IOException) {
            return unanswered(::mark)
        } finally {
            answered.remove(ask)
        }
        Notifications.clearAsk(context, ask)
        sync(chat)
        return true
    }

    private fun unanswered(mark: (Boolean?) -> Unit): Boolean {
        mark(null)
        _state.update { it.copy(notice = "Der Server ist nicht erreichbar, deine Antwort ist nicht angekommen.") }
        return false
    }

    /**
     * Sends what is waiting in any chat, then fetches the chat list and what is new in [chat].
     * Returns false when the server was not reached.
     */
    suspend fun sync(chat: String? = _state.value.current): Boolean = syncLock.withLock {
        val api = api() ?: return false
        try {
            val changed = flush(api)
            for (id in (changed + chat).distinct()) fetch(api, id)
            scope.launch { save() }
            if (visible && chat != null && _state.value.chat(chat)?.live == false) watch(chat)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            if (e.status == 401) forget("Dieses Handy wurde entkoppelt. Hol dir von Claude einen neuen Code.")
            else _state.update { it.copy(link = Link.Offline) }
            false
        } catch (_: PcAway) {
            // The way to the PC works, but nobody is there.
            pcGone = true
            _state.update { s -> s.copy(link = if (s.online) Link.Online else Link.Offline, chats = s.chats.map { if (it.presence == Presence.Away) it else it.copy(presence = Presence.Away) }) }
            false
        } catch (e: Exception) {
            _state.update { it.copy(link = Link.Offline) }
            false
        } finally {
            if (!visible) rest()
        }
    }

    /** A big picture may take a while without anything being wrong. */
    @Volatile
    private var uploading = false

    /** Returns the chats it sent something to. */
    private suspend fun flush(api: Api): List<String> {
        val waiting = _state.value.talks.filterValues { it.outbox.isNotEmpty() }
        for ((id, talk) in waiting) {
            for (m in talk.outbox) {
                try {
                    if (m.file != null && m.file.id !in uploaded) {
                        uploading = true
                        try {
                            api.upload(m.file.id, files.get(m.file).readBytes())
                        } finally {
                            uploading = false
                        }
                        uploaded += m.file.id
                    }
                    // Repeating a send is safe: the server recognises the cid.
                    api.post("messages", JSONObject().put("chat", id).put("text", m.text).put("cid", m.cid).put("file", m.file?.toJson()))
                } catch (e: ApiException) {
                    // The server lost the file in between. The next try uploads it again.
                    if (e.status == 409) uploaded -= m.file!!.id
                    if (e.status != 404) throw e
                    // Must not block the other chats forever.
                    _state.update { s ->
                        s.withTalk(id) { t -> t.copy(outbox = t.outbox.filterNot { it.cid == m.cid }) }
                            .copy(notice = "Nicht gesendet, weil es den Chat nicht mehr gibt: „${m.summary.take(80)}“")
                    }
                }
            }
        }
        return waiting.keys.toList()
    }

    private suspend fun fetch(api: Api, chat: String?) {
        do {
            val seen = _state.value.events[chat]?.lastOrNull()?.n ?: 0
            val path = "sync?tag=$tag" + if (chat == null) (if (visible) "" else "&away") else "&chat=$chat&after=${_state.value.talk(chat).lastId}&live=$seen" +
                (if (chat in panelsWanted) "&panel=${_state.value.panels[chat]?.hash.orEmpty()}" else "") +
                // Only what is on screen counts as looked at. The PC gets that chat ready.
                if (visible && chat == _state.value.current) "" else "&away"
            val asked = SystemClock.elapsedRealtime()
            // The PC may have sent the answer already. Now and then it has to hear that somebody is still looking.
            val reply = wire.foreseen(path)?.takeIf { asked - lookedAt < 25_000 }?.let { JSONObject(String(it)) }
                // A line straight to the PC, or through the server, notices by itself when it is dead.
                ?: api.get(if (!wire.joined && visible && hears && asked - heardAt > 8_000) "$path&echo" else path).also { lookedAt = asked }
            if (reply.optBoolean("echo")) scope.launch { prove(asked) }
            // The PC reports every few seconds while the app is open. It gets a moment to notice that it is.
            pcGone = !wire.joined && visible && asked - visibleSince > 25_000 && reply.optLong("pc") > 35_000
            val fresh = reply.getJSONArray("messages").map(Message::from)
            val events = reply.optJSONArray("events").map(Event::from).filter { it.n > seen }
            val panel = reply.optJSONObject("panel")?.let { runCatching { Panel.from(it) }.getOrNull() }
            // An unchanged list is left out.
            reply.optJSONArray("chats")?.let { listed = it.map(Chat::from) }
            tag = reply.optString("tag")
            val here = listed.mapTo(HashSet()) { it.id }
            val chats = (listed + opening.values.filter { it.id !in here }).sortedByDescending { it.recent }
            var again = false
            _state.update { s ->
                val ids = chats.mapTo(HashSet()) { it.id }
                // The PC knows less than this phone, for example after its database came back from a copy. From then on it counts anew.
                val restarted = chats.filter { c -> c.last != null && c.last.id < s.talk(c.id).lastId }.mapTo(HashSet()) { it.id }
                again = chat in restarted
                val merged = chats.map { c ->
                    // A mark set here may still be on its way to the server.
                    val mine = s.chat(c.id)?.takeIf { c.id !in restarted } ?: return@map c
                    c.copy(phoneRead = maxOf(c.phoneRead, mine.phoneRead), urgent = maxOf(c.urgent, mine.urgent),
                        presence = if (opening.containsKey(c.id)) Presence.Busy else if (pcGone) Presence.Away else c.presence,
                        info = (c.info ?: mine.info)?.let { setting[c.id]?.invoke(it) ?: it },
                        asks = c.asks.map { a -> a.copy(allowed = a.allowed ?: answered[a.id]) })
                }
                val next = if (chat == null || fresh.isEmpty()) s else s.withTalk(chat) { t ->
                    val arrived = fresh.mapTo(HashSet()) { it.cid }
                    Talk(t.messages + fresh, t.outbox.filterNot { it.cid in arrived })
                }
                next.copy(
                    chats = merged,
                    talks = next.talks.filter { (id, talk) -> id in ids || talk.outbox.isNotEmpty() }
                        .mapValues { (id, talk) -> if (id in restarted) Talk(emptyList(), talk.outbox) else talk },
                    current = s.current?.takeIf { it in ids },
                    link = Link.Online,
                    online = true,
                    panels = if (chat != null && panel != null) next.panels + (chat to panel) else next.panels,
                    events = merged.filter { it.live }.associate { c ->
                        c.id to s.events[c.id].orEmpty().let { old ->
                            // After a long time away there is a hole between the old ones and the new.
                            val last = old.lastOrNull()?.n ?: 0
                            val add = if (c.id == chat) events.filter { it.n > last } else emptyList()
                            // The server has started counting again.
                            if (c.total in 0..(last - 100)) emptyList() else if (add.isEmpty()) old else if (add.first().n > last + 1) add else (old + add).takeLast(400)
                        }
                    },
                    writing = s.writing?.takeUnless { w -> w.chat == chat && (fresh.any { it.fromClaude } || events.any { it.kind == "text" || it.kind == "tool" }) },
                )
            }
            Notifications.keepAsks(context, chats.flatMap { it.asks }.filter { it.allowed == null }.mapTo(HashSet()) { it.id })
        } while (fresh.size >= 200 || again || wire.foresaw)
    }

    /** When this phone last asked for news itself. */
    private var lookedAt = 0L

    /** The server's last chat list, and its mark for it. Only touched under [syncLock]. */
    private var listed = emptyList<Chat>()
    private var tag = ""

    /** Lets everything sent so far in this chat reach Claude in the middle of its work. */
    suspend fun sendNow(chat: String) {
        val now = _state.value
        val before = now.chat(chat) ?: return
        val id = now.talk(chat).undelivered(before)?.id ?: return
        _state.update { s -> s.withChat(chat) { it.copy(urgent = maxOf(it.urgent, id)) } }
        try {
            api()?.post("chat", JSONObject().put("chat", chat).put("urgent", id))
        } catch (_: IOException) {
            // Brings the button back.
            _state.update { s -> s.withChat(chat) { it.copy(urgent = before.urgent) } }
        }
    }

    suspend fun markRead(chat: String) {
        val now = _state.value
        val id = now.talk(chat).unread(now.chat(chat)).lastOrNull()?.id ?: return
        _state.update { s -> s.withChat(chat) { it.copy(phoneRead = maxOf(it.phoneRead, id)) } }
        save()
        try {
            api()?.post("chat", JSONObject().put("chat", chat).put("read", id))
        } catch (_: IOException) {
            // Only affects the receipt Claude sees. The next read mark covers it.
        }
    }

    suspend fun setHidden(chat: String, hidden: Boolean) {
        try {
            api()?.post("chat", JSONObject().put("chat", chat).put("hidden", hidden))
            sync()
        } catch (_: IOException) {
            _state.update { it.copy(notice = "Dein PC ist nicht erreichbar, es hat sich nichts geändert.") }
        }
    }

    fun unpair() {
        val api = api()
        scope.launch {
            try {
                api?.post("pair/remove")
                syncLock.withLock { forget(null) }
            } catch (e: IOException) {
                _state.update { it.copy(notice = "Dein PC ist nicht erreichbar, das Handy ist noch gekoppelt.") }
            }
        }
    }

    @Volatile
    private var updateCheckedAt = 0L

    /** Returns false when the server did not answer. */
    suspend fun checkUpdate(now: Boolean = false): Boolean {
        if (!now && System.currentTimeMillis() - updateCheckedAt < 3_600_000) return true
        return try {
            val (newest, from) = newestVersion()
            updateFrom = from
            updateCheckedAt = System.currentTimeMillis()
            _state.update { it.copy(update = newest.getString("name").takeIf { newest.getInt("code") > BuildConfig.VERSION_CODE }) }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Not important enough to bother anyone who did not ask.
            false
        }
    }

    @Volatile
    private var updateFrom: Api? = null

    /** The user's own server if it offers the app, and otherwise the project's page. */
    private suspend fun newestVersion(): Pair<JSONObject, Api> {
        web()?.let { own ->
            try {
                return own.version() to own
            } catch (e: ApiException) {
                if (e.status != 404) throw e
            }
        }
        val project = Api("${BuildConfig.PROJECT}/releases/latest/download", null)
        return project.version() to project
    }

    /** Throws away pictures, files and old chat views. They come back from the server when they are needed. */
    suspend fun clearCache() = withContext(Dispatchers.IO) {
        files.clear()
        eventDir.deleteRecursively()
        keptEvents.clear()
    }

    suspend fun cacheSize(): Long = withContext(Dispatchers.IO) { files.size() + eventDir.walkTopDown().filter { it.isFile }.sumOf { it.length() } }

    /** Loads the newest version and hands it to Android, which asks the user before it installs anything. */
    val updater = Updater(context, this) { updateFrom ?: newestVersion().second }

    // ---- From other apps

    /** Another app has shared something. The user first says which chat it is for. */
    fun receive(shared: Shared) = _state.update { it.copy(shared = shared) }

    /** [chat] null is a new one. */
    fun takeShared(chat: String?) {
        val shared = _state.value.shared ?: return
        open(chat)
        _state.update { it.copy(shared = null, draft = shared) }
    }

    fun dropShared() = _state.update { it.copy(shared = null) }

    /** The text field has it now. */
    fun draftTaken() = _state.update { it.copy(draft = null) }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    private suspend fun forget(notice: String?) {
        wire.cut()
        optionPrefs.edit { putString("server", lastServer) }
        prefs.edit(commit = true) { clear() }
        downloads.cancelAll()
        runCatching { UnifiedPush.unregister(context) }
        listed = emptyList()
        tag = ""
        bell = null
        keptEvents.clear()
        _state.value = AppState(notice = notice, options = _state.value.options.copy(muted = emptySet()))
        saveLock.withLock {
            withContext(Dispatchers.IO) {
                index.delete()
                talkDir.deleteRecursively()
                eventDir.deleteRecursively()
                asideDir.deleteRecursively()
                files.clear()
            }
            saved = AppState()
        }
        Notifications.clearAll(context)
    }
}
