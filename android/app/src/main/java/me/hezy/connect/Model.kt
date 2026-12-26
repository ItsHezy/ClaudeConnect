package me.hezy.connect

import org.json.JSONArray
import org.json.JSONObject

/** A file that is on the PC. [at]: when it was changed there. */
data class PcFile(val path: String, val name: String, val type: String, val size: Long, val at: Long) {
    val isVideo get() = type.startsWith("video/")
    val hasPreview get() = isVideo || type.startsWith("image/") && type != "image/svg+xml"

    fun toJson(): JSONObject = JSONObject().put("path", path).put("name", name).put("type", type).put("size", size).put("at", at)

    companion object {
        fun from(json: JSONObject) = PcFile(json.getString("path"), json.getString("name"), json.getString("type"), json.getLong("size"), json.getLong("at"))
    }
}

/** A picture or file. [w] and [h] are 0 when unknown. [pc]: it is too big for the server and stays on the PC until someone wants it. */
data class Attachment(val id: String, val name: String, val type: String, val size: Long, val w: Int, val h: Int, val pc: PcFile? = null) {
    val isPicture get() = pc == null && type.startsWith("image/") && type != "image/svg+xml"

    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("name", name).put("type", type).put("size", size).put("w", w).put("h", h).put("path", pc?.path).put("at", pc?.at)

    companion object {
        /** Ids become folder names, so nothing else gets through. */
        private val ID = Regex("""[\w-]{16,64}""")

        fun from(json: JSONObject) = Attachment(
            id = json.getString("id").also { require(ID.matches(it)) },
            name = json.getString("name"),
            type = json.getString("type"),
            size = json.getLong("size"),
            w = json.optInt("w"),
            h = json.optInt("h"),
            pc = if (json.has("path")) PcFile.from(json) else null,
        )
    }
}

/** [id] is the position on the server. 0 means it has not been accepted yet. */
data class Message(
    val id: Int, val fromClaude: Boolean, val text: String, val at: Long, val cid: String, val file: Attachment? = null,
) {
    /** For places that only have room for text. */
    val summary get() = plain(text).ifBlank { if (file?.isPicture == true) "📷 Bild" else "📎 ${file?.name}" }

    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("from", if (fromClaude) "claude" else "phone")
        .put("text", text).put("at", at).put("cid", cid).put("file", file?.toJson())

    companion object {
        fun from(json: JSONObject) = Message(
            id = json.getInt("id"),
            fromClaude = json.getString("from") == "claude",
            text = json.getString("text"),
            at = json.getLong("at"),
            cid = json.optString("cid"),
            file = json.optJSONObject("file")?.let(Attachment::from),
        )
    }
}

fun <T> JSONArray?.map(read: (JSONObject) -> T): List<T> =
    if (this == null) emptyList() else List(length()) { read(getJSONObject(it)) }

fun <T> List<T>.toJson(write: (T) -> JSONObject) = JSONArray().also { array -> forEach { array.put(write(it)) } }

enum class Link { Connecting, Online, Offline }

data class Option(val label: String, val text: String)

data class Question(val question: String, val header: String, val multi: Boolean, val options: List<Option>)

enum class AskKind { Permission, Plan, Question }

/** A prompt that is open on the PC and waits for the user. */
data class Ask(
    val id: String, val at: Long, val kind: AskKind, val tool: String, val title: String, val body: String, val lang: String,
    /** [body] is not all of it. */
    val cut: Boolean,
    val questions: List<Question>,
    /** What Claude could do from now on without asking, or empty when that is not on offer. */
    val always: String,
    /** What the user decided here, or null while that is open. An answered question counts as allowed. */
    val allowed: Boolean?,
) {
    companion object {
        fun from(json: JSONObject) = Ask(
            id = json.getString("id"), at = json.getLong("at"), tool = json.getString("tool"), title = json.optString("title"),
            kind = when (json.optString("kind")) {
                "plan" -> AskKind.Plan
                "question" -> AskKind.Question
                else -> AskKind.Permission
            },
            body = json.optString("body"), lang = json.optString("lang"), cut = json.optBoolean("cut"),
            questions = json.optJSONArray("questions").map { q ->
                Question(
                    q.getString("question"), q.optString("header"), q.optBoolean("multi"),
                    q.optJSONArray("options").map { Option(it.getString("label"), it.optString("text")) },
                )
            },
            always = json.optString("always"),
            allowed = if (json.isNull("answer")) null else json.optString("answer").let { if (it.isEmpty()) null else it != "deny" },
        )
    }
}

/**
 * Settings of a chat and how full it is. [here]: the phone may change them. [own]: it was opened on a phone. [pc]: it is open in the app on the PC.
 * [hold]: why a text waits there: "busy", because Claude works on something from the PC, or "tasks", because something runs in the background.
 */
data class Info(
    val model: String, val effort: String, val mode: String, val folder: String, val branch: String, val own: Boolean, val here: Boolean,
    val used: Long, val max: Long, val pc: Boolean = false, val hold: String = "",
) {
    val fill get() = if (max > 0) (used.toFloat() / max).coerceIn(0f, 1f) else 0f

    fun toJson(): JSONObject = JSONObject().put("model", model).put("effort", effort).put("mode", mode).put("folder", folder).put("branch", branch)
        .put("own", own).put("here", here).put("used", used).put("max", max)

    companion object {
        fun from(json: JSONObject) = Info(
            json.optString("model"), json.optString("effort"), json.optString("mode").ifEmpty { "default" }, json.optString("folder"),
            json.optString("branch"), json.optBoolean("own"), json.optBoolean("here"), json.optLong("used"), json.optLong("max"),
            json.optBoolean("pc"), json.optString("hold"),
        )
    }
}

/** What a Claude session is doing. Ready is closed, but a text opens it. Away hears nothing, for example because the PC is off. */
enum class Presence { Busy, Idle, Ready, Away }

/** One Claude Code session on the PC, as the server describes it. */
data class Chat(
    val id: String,
    val title: String,
    val project: String,
    /** When the session was last used on the PC, to about ten minutes. */
    val usedAt: Long,
    val starred: Boolean,
    val presence: Presence,
    /** The newest message, shortened. */
    val last: Message?,
    val claudeRead: Int,
    val phoneRead: Int,
    /** Texts up to this id were sent with "Send now", so they do not wait until Claude is done. */
    val urgent: Int,
    val hidden: Boolean,
    /** The user wants to see everything Claude does here, not only messages. */
    val live: Boolean,
    /** How many events the server has counted for the live view, or -1. */
    val total: Int = -1,
    /** Oldest first. Not saved, because they are only true right now. */
    val asks: List<Ask> = emptyList(),
    /** Null until the PC has told it. */
    val info: Info? = null,
) {
    /** Chats opened on a phone have ids like this. */
    val own get() = id.startsWith("pocket_")
    val needsOk get() = asks.any { it.allowed == null }
    val unread get() = last != null && last.fromClaude && last.id > phoneRead
    val recent get() = maxOf(usedAt, last?.at ?: 0)

    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("title", title).put("project", project).put("at", usedAt).put("starred", starred)
        .put("state", presence.name.lowercase()).put("last", last?.toJson())
        .put("readClaude", claudeRead).put("readPhone", phoneRead).put("urgent", urgent).put("hidden", hidden)
        .put("live", JSONObject().put("on", live)).put("info", info?.toJson())

    companion object {
        /** Ids become file names, so nothing else gets through. */
        val ID = Regex("""[\w-]{8,80}""")

        fun from(json: JSONObject) = Chat(
            id = json.getString("id").also { require(ID.matches(it)) },
            title = json.getString("title"),
            project = json.getString("project"),
            usedAt = json.getLong("at"),
            starred = json.getBoolean("starred"),
            presence = when (json.getString("state")) {
                "busy" -> Presence.Busy
                "idle" -> Presence.Idle
                "ready" -> Presence.Ready
                else -> Presence.Away
            },
            last = json.optJSONObject("last")?.let(Message::from),
            claudeRead = json.getInt("readClaude"),
            phoneRead = json.getInt("readPhone"),
            urgent = json.getInt("urgent"),
            hidden = json.getBoolean("hidden"),
            live = json.optJSONObject("live")?.optBoolean("on") ?: false,
            total = json.optJSONObject("live")?.optInt("total", -1) ?: -1,
            asks = json.optJSONArray("asks").map(Ask::from),
            info = json.optJSONObject("info")?.let(Info::from),
        )
    }
}

/** One thing that happened in a session, for the live view. A tool and its result share an [id]. [files]: those a text names. */
data class Event(
    val n: Int, val at: Long, val kind: String, val text: String,
    val id: String, val name: String, val title: String, val lang: String, val ok: Boolean, val files: List<PcFile> = emptyList(),
) {
    fun toJson(): JSONObject = JSONObject().put("n", n).put("at", at).put("k", kind).put("t", text).put("id", id).put("name", name).put("title", title)
        .put("lang", lang).put("ok", ok).put("files", files.takeIf { it.isNotEmpty() }?.toJson(PcFile::toJson))

    companion object {
        fun from(json: JSONObject) = Event(
            n = json.getInt("n"), at = json.getLong("at"), kind = json.getString("k"), text = json.optString("t"),
            id = json.optString("id"), name = json.optString("name"), title = json.optString("title"),
            lang = json.optString("lang"), ok = json.optBoolean("ok", true), files = json.optJSONArray("files").map(PcFile::from),
        )
    }
}

data class Step(val text: String, val state: String)

/** Claude's list of steps as the PC app shows it: a sentence and what there is to do. */
data class Steps(val intro: String, val items: List<Step>) {
    companion object {
        fun from(text: String) = runCatching {
            val json = JSONObject(text)
            Steps(json.optString("intro"), json.getJSONArray("items").map { Step(it.getString("text"), it.optString("state")) })
        }.getOrNull()?.takeIf { it.items.isNotEmpty() }
    }
}

/** What Claude is writing in [chat] right now. */
data class Writing(val chat: String, val text: String)

/** One changed file. [hidden]: it may hold secrets, so the PC keeps its contents. */
data class Change(val path: String, val kind: String, val add: Int, val del: Int, val diff: String, val hidden: Boolean)

data class Command(val name: String, val text: String)

/** A question in the side chat of a chat, and what came back: an [answer], or a [problem]. */
data class Aside(val id: String, val question: String, val at: Long, val answer: String? = null, val problem: String? = null) {
    val waits get() = answer == null && problem == null

    fun toJson(): JSONObject = JSONObject().put("id", id).put("question", question).put("at", at).put("answer", answer).put("problem", problem)

    companion object {
        /** One without an answer was still on its way when the app ended. */
        fun from(json: JSONObject): Aside {
            val answer = json.optString("answer").ifEmpty { null }
            return Aside(json.getString("id"), json.getString("question"), json.getLong("at"), answer, if (answer != null) null else json.optString("problem").ifEmpty { "Die Antwort ist nicht mehr angekommen." })
        }
    }
}

/** Something that goes on in the background of a chat. [end] is 0 while it runs. */
data class Task(val id: String, val name: String, val agent: Boolean, val state: String, val at: Long, val end: Long)

/** An agent Claude has started. [last] is what it did last. */
data class Agent(
    val id: String, val name: String, val type: String, val model: String, val state: String, val at: Long, val end: Long, val tools: Int, val last: String,
) {
    val running get() = state == "running"
}

data class Commit(val id: String, val title: String, val by: String, val at: Long, val files: Int, val add: Int, val del: Int)

/** What the PC says about itself. */
/** [lost]: when the PC lost its line to the server during the last day. */
data class Health(
    val name: String, val claude: String, val version: Int, val since: Long, val bell: Boolean, val open: Int, val free: Long, val memory: Long, val lost: List<Long>,
    /** When the phone speaks up about what was started at the PC. Empty when the PC does not know that yet. */
    val done: String,
    /** Percent of the whole processor that Claude Connect has used since it started. */
    val cpu: Double?,
    /** The PC can be reached straight from outside. */
    val reachable: Boolean,
) {
    companion object {
        fun from(json: JSONObject) = Health(
            json.optString("pc"), json.optString("claude"), json.optInt("version"), json.optLong("since"), json.optBoolean("bell"), json.optInt("open"),
            json.optLong("free"), json.optLong("memory"), json.optJSONArray("lost").map { it.getLong("at") },
            json.optString("done"), if (json.has("cpu")) json.getDouble("cpu") else null,
            json.optJSONObject("home")?.optBoolean("open") == true,
        )
    }
}

/** Something from another app. */
data class Shared(val text: String, val files: List<android.net.Uri>)

/** One place where the words of a search were said. */
data class Hit(val chat: String, val at: Long, val fromClaude: Boolean, val text: String)

data class Found(val hits: List<Hit>, val more: Boolean) {
    companion object {
        fun from(json: JSONObject) = Found(json.optJSONArray("hits").map { Hit(it.getString("chat"), it.optLong("at"), it.optString("from") == "claude", it.getString("text")) }, json.optBoolean("more"))
    }
}

/** What the side panel shows. [hash] tells the server which one is here already. */
data class Panel(
    val hash: String, val plan: List<Step>, val files: List<Change>, val total: Int, val fromGit: Boolean, val branch: String, val folder: String,
    val commands: List<Command>, val tasks: List<Task>, val tasksDone: Int, val tasksFailed: Int,
    /** The changed files are still being collected on the PC. */
    val later: Boolean,
    val agents: List<Agent>, val agentsTotal: Int, val commits: List<Commit>,
) {
    companion object {
        fun from(json: JSONObject) = Panel(
            hash = json.getString("hash"),
            plan = json.optJSONArray("plan").map { Step(it.getString("text"), it.optString("state")) },
            files = json.optJSONArray("files").map {
                Change(it.getString("path"), it.optString("kind"), it.optInt("add"), it.optInt("del"), it.optString("diff"), it.optBoolean("hidden"))
            }.distinctBy { it.path },
            total = json.optInt("total"), fromGit = json.optString("from") == "git", branch = json.optString("branch"),
            folder = json.optString("folder"), tasksDone = json.optInt("tasksDone"), tasksFailed = json.optInt("tasksFailed"),
            tasks = json.optJSONArray("tasks").map {
                Task(it.getString("id"), it.getString("name"), it.optString("kind") == "agent", it.optString("state"), it.optLong("at"), it.optLong("end"))
            }.distinctBy { it.id },
            commands = json.optJSONArray("commands").map { Command(it.getString("name"), it.optString("text")) },
            later = json.optString("from") == "later",
            agents = json.optJSONArray("agents").map {
                Agent(
                    it.getString("id"), it.getString("name"), it.optString("type"), it.optString("model"), it.optString("state"), it.optLong("at"), it.optLong("end"),
                    it.optInt("tools"), it.optString("last"),
                )
            }.distinctBy { it.id },
            agentsTotal = json.optInt("agentsTotal"),
            commits = json.optJSONArray("commits").map {
                Commit(it.getString("id"), it.optString("title"), it.optString("by"), it.optLong("at"), it.optInt("files"), it.optInt("add"), it.optInt("del"))
            }.distinctBy { it.id },
        )
    }
}

/** A model Claude Code offers on the PC. */
data class Model(val id: String, val name: String, val text: String, val efforts: List<String>, val window: Long)

/** A folder on the PC. [trusted]: the user has worked there with Claude before, so its settings may run. */
data class Place(val path: String, val name: String, val trusted: Boolean) {
    fun toJson(): JSONObject = JSONObject().put("path", path).put("name", name).put("trusted", trusted)

    companion object {
        fun from(json: JSONObject) = Place(json.getString("path"), json.getString("name"), json.optBoolean("trusted"))
    }
}

/** What the PC can do. Kept between runs, so menus open at once. */
data class About(
    val models: List<Model>, val modes: List<String>, val model: String, val effort: String, val mode: String,
    val recents: List<Place>, val drives: List<String>, val home: String,
) {
    companion object {
        fun from(json: JSONObject) = About(
            models = json.optJSONArray("models").map {
                Model(it.getString("id"), it.getString("name"), it.optString("text"), it.optJSONArray("efforts").strings(), it.optLong("window"))
            },
            modes = json.optJSONArray("modes").strings(), model = json.optString("model"), effort = json.optString("effort"),
            mode = json.optString("mode"), recents = json.optJSONArray("recents").map(Place::from), drives = json.optJSONArray("drives").strings(),
            home = json.optString("home"),
        )
    }
}

fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else List(length()) { getString(it) }

data class Limit(val kind: String, val model: String, val percent: Int, val resetsAt: Long)

data class Usage(val plan: String, val limits: List<Limit>) {
    companion object {
        fun from(json: JSONObject) = Usage(
            json.optString("plan"),
            json.optJSONArray("limits").map { Limit(it.optString("kind"), it.optString("model"), it.optInt("percent"), it.optLong("resetsAt")) },
        )
    }
}

/** What fills the context window. */
data class Filling(val used: Long, val max: Long, val parts: List<Triple<String, String, Long>>) {
    companion object {
        fun from(json: JSONObject) = Filling(
            json.optLong("used"), json.optLong("max"),
            json.optJSONArray("parts").map { Triple(it.optString("id"), it.optString("name"), it.optLong("tokens")) },
        )
    }
}

/** Folders in one folder of the PC. [parent] is empty at the top of a drive. */
data class Listing(val at: Place, val parent: String, val folders: List<String>, val more: Int) {
    companion object {
        fun from(json: JSONObject) = Listing(Place.from(json), json.optString("parent"), json.optJSONArray("folders").strings(), json.optInt("more"))
    }
}

/** A folder of the PC with its files, newest first. [newest]: those below the folder a chat works in. */
data class Shelf(val path: String, val name: String, val parent: String, val folders: List<String>, val files: List<PcFile>, val more: Int, val newest: List<PcFile>) {
    companion object {
        fun from(json: JSONObject) = Shelf(
            json.getString("path"), json.getString("name"), json.optString("parent"), json.optJSONArray("folders").strings(), json.optJSONArray("files").map(PcFile::from),
            json.optInt("more") + json.optInt("moreFiles"), json.optJSONArray("newest").map(PcFile::from),
        )
    }
}

/** What the next new chat starts with. Empty fields follow the PC. */
data class Picks(val folder: Place? = null, val model: String = "", val effort: String = "", val mode: String = "")

/** The messages of one chat that are on this phone. */
data class Talk(val messages: List<Message> = emptyList(), val outbox: List<Message> = emptyList()) {
    val lastId get() = messages.lastOrNull()?.id ?: 0

    fun unread(chat: Chat?) = messages.filter { it.fromClaude && it.id > (chat?.phoneRead ?: 0) }

    /** The newest text of mine that the server has but Claude has not seen. */
    fun undelivered(chat: Chat) = messages.lastOrNull { !it.fromClaude }?.takeIf { it.id > chat.claudeRead }
}

data class AppState(
    val paired: Boolean = false,
    /** Most recently used first. */
    val chats: List<Chat> = emptyList(),
    val talks: Map<String, Talk> = emptyMap(),
    /** What the live views show. The files only hold those of the chats used last. */
    val events: Map<String, List<Event>> = emptyMap(),
    val writing: Writing? = null,
    val options: Options = Options(),
    /** Side chats by the chat they belong to. */
    val asides: Map<String, List<Aside>> = emptyMap(),
    /** Side panels by chat. Only kept while the app runs. */
    val panels: Map<String, Panel> = emptyMap(),
    /** Id of the chat on screen. Null shows the start of a new one. */
    val current: String? = null,
    val about: About? = null,
    val picks: Picks = Picks(),
    /** The first text of a chat that could not be opened, to try again. */
    val returned: String? = null,
    val link: Link = Link.Connecting,
    /** The PC itself is on the line. Somebody new has no chats that could tell. */
    val joined: Boolean = false,
    /** The phone has a network. */
    val online: Boolean = true,
    val pushFailed: Boolean = false,
    val notice: String? = null,
    /** Name of a newer version of this app, if there is one. */
    val update: String? = null,
    /** What another app has shared, until the user has picked a chat, and then until the text field has taken it. */
    val shared: Shared? = null, val draft: Shared? = null,
) {
    fun chat(id: String?) = chats.find { it.id == id }
    val reachable get() = link == Link.Online && (joined || chats.any { it.presence != Presence.Away })
    fun talk(id: String?) = talks[id] ?: Talk()
    fun withTalk(id: String, change: (Talk) -> Talk) = copy(talks = talks + (id to change(talk(id))))
    fun withAsides(id: String, change: (List<Aside>) -> List<Aside>) = change(asides[id].orEmpty()).let { copy(asides = if (it.isEmpty()) asides - id else asides + (id to it)) }
    fun withChat(id: String, change: (Chat) -> Chat) = copy(chats = chats.map { if (it.id == id) change(it) else it })
}
