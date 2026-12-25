package me.hezy.connect

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.os.SystemClock
import android.util.Base64
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

data class PcTab(val name: String, val on: Boolean)

/** A page can ask something in a window of its own. Without [buttons] it can only be closed from here. */
data class PcQuestion(val title: String, val text: String, val buttons: List<String>)

/**
 * The browser in the Claude app on the PC. [state] is "" until the PC has said something, "ok" with a page and "blank" for an empty tab.
 * Otherwise [text] says what is wrong and [way] what the PC can do about it.
 */
data class PcPage(
    val state: String = "", val text: String = "", val way: String = "", val tabs: List<PcTab> = emptyList(), val url: String = "", val back: Boolean = false, val forward: Boolean = false,
    val writes: Boolean = false, val secret: Boolean = false, val question: PcQuestion? = null, val picture: Bitmap? = null,
    /** Goes up with every change of [picture], which is painted over and stays the same one. */
    val frame: Int = 0,
    /** Goes up when the PC has answered taps or keys, so [writes] is about them. */
    val answer: Int = 0,
    val late: Boolean = false,
)

/** Shows and works that browser. Pictures come over the line the app listens on anyway, see skill/text-me/browser.mjs. */
class PcBrowser(private val repo: Repo) {
    private val _page = MutableStateFlow(PcPage())
    val page: StateFlow<PcPage> = _page

    private class Wish(val op: JSONArray?, val steer: JSONObject?, val at: Long = SystemClock.elapsedRealtime())

    private val wishes = ArrayDeque<Wish>()

    /** Counts up when there is something to send. */
    private val due = MutableStateFlow(0)

    @Volatile
    private var id = ""
    private var last = 0
    private var seen = 0
    private var whole = false

    /** Lets the PC get ready before somebody looks, because starting takes a moment there. */
    suspend fun wake() {
        runCatching { repo.touch(JSONObject().put("v", UUID.randomUUID().toString()).put("wake", true)) }
    }

    /** Keeps the browser on screen up to date until it is cancelled. */
    suspend fun show(width: Int) {
        val mine = UUID.randomUUID().toString()
        synchronized(wishes) { wishes.clear() }
        last = 0
        whole = true
        _page.value = PcPage()
        id = mine
        var n = 0
        val began = SystemClock.elapsedRealtime()
        try {
            while (true) {
                val before = due.value
                n++
                val message = JSONObject().put("v", mine).put("n", n).put("seen", last).put("width", width)
                if (whole) message.put("all", true)
                whole = false
                take(message)
                val sent = try {
                    repo.touch(message)
                    true
                } catch (e: IOException) {
                    // What was tapped is not done later, because the page may look different then.
                    synchronized(wishes) { wishes.clear() }
                    whole = true
                    false
                }
                val silent = _page.value.state.isEmpty()
                if (silent && SystemClock.elapsedRealtime() - began > 9_000) _page.update { it.copy(late = true) }
                if (!sent) delay(1_500)
                // A word now and then tells the PC that somebody still looks.
                withTimeoutOrNull(if (silent) 3_000 else 5_000) { due.first { it != before } }
                if (silent && _page.value.state.isEmpty()) whole = true
                // Several at once go together.
                delay(25)
            }
        } finally {
            if (id == mine) id = ""
            repo.scope.launch { runCatching { repo.touch(JSONObject().put("v", mine).put("end", true)) } }
        }
    }

    /** Puts what waits into the message: any number of taps and keys, and after them one button of the browser. */
    private fun take(message: JSONObject) = synchronized(wishes) {
        val ops = JSONArray()
        while (wishes.isNotEmpty() && ops.length() < 100) {
            val wish = wishes.removeFirst()
            if (SystemClock.elapsedRealtime() - wish.at > 8_000) continue
            if (wish.steer != null) {
                message.put("steer", wish.steer)
                break
            }
            ops.put(wish.op)
        }
        if (ops.length() > 0) message.put("ops", ops)
        if (wishes.isNotEmpty()) due.update { it + 1 }
    }

    private fun wish(wish: Wish) {
        synchronized(wishes) { wishes.addLast(wish) }
        due.update { it + 1 }
    }

    /** "tap", "press", "move" and "lift", at a place of the page from 0 to 1. */
    fun point(what: String, x: Float, y: Float) = wish(Wish(JSONArray().put(what).put(x.toDouble()).put(y.toDouble()), null))

    /** Moves the page like a finger does, in parts of the page. */
    fun scroll(x: Float, y: Float, dx: Float, dy: Float) {
        synchronized(wishes) {
            val before = wishes.lastOrNull()?.op?.takeIf { it.optString(0) == "wheel" }
            if (before != null) {
                before.put(3, before.getDouble(3) + dx).put(4, before.getDouble(4) + dy)
                return due.update { it + 1 }
            }
        }
        wish(Wish(JSONArray().put("wheel").put(x.toDouble()).put(y.toDouble()).put(dx.toDouble()).put(dy.toDouble()), null))
    }

    fun type(text: String) {
        if (text.isNotEmpty()) wish(Wish(JSONArray().put("text").put(text), null))
    }

    fun key(name: String, times: Int = 1) {
        if (times > 0) wish(Wish(JSONArray().put("key").put(name).put(times), null))
    }

    /** The buttons of the browser: back, forward, reload, new, tab, close, go, open, raise and reply. */
    fun steer(what: String, n: Int = -1, url: String = "") {
        wish(Wish(null, JSONObject().put("what", what).put("n", n).put("url", url)))
        // Shows at once which tab it will be.
        if (what == "tab") _page.update { it.copy(tabs = it.tabs.mapIndexed { i, tab -> tab.copy(on = i == n) }) }
        if (what == "reply") _page.update { it.copy(question = null) }
    }

    /** News from the PC, on the thread that reads the line. */
    fun heard(view: JSONObject) {
        if (view.optString("v") != id || id.isEmpty()) return
        val k = view.optInt("k")
        val all = view.optBoolean("whole")
        // Every picture only holds what is new. When one is missing, only a whole one helps.
        if (!all && k != last + 1) {
            whole = true
            return due.update { it + 1 }
        }
        val mine = id
        val parts = view.optJSONArray("parts") ?: JSONArray()
        val pieces = List(parts.length()) { i ->
            val part = parts.getJSONObject(i)
            val bytes = Base64.decode(part.getString("data"), Base64.DEFAULT)
            Triple(part.getInt("x").toFloat(), part.getInt("y").toFloat(), BitmapFactory.decodeByteArray(bytes, 0, bytes.size))
        }
        last = k
        repo.scope.launch(Dispatchers.Main) {
            if (id == mine) apply(view, pieces)
        }
        due.update { it + 1 }
    }

    /** Painted on the main thread, so no half picture is ever drawn. */
    private fun apply(view: JSONObject, pieces: List<Triple<Float, Float, Bitmap?>>) {
        val old = _page.value
        val w = view.optInt("w")
        val h = view.optInt("h")
        val bar = view.optJSONObject("bar") ?: JSONObject()
        val state = bar.optString("state")
        val picture = when {
            state != "ok" || w <= 0 || h <= 0 -> null
            old.picture != null && old.picture.width == w && old.picture.height == h -> old.picture
            else -> Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        }
        if (picture != null) Canvas(picture).let { canvas -> pieces.forEach { (x, y, piece) -> if (piece != null) canvas.drawBitmap(piece, x, y, null) } }
        val field = bar.optJSONObject("field")
        _page.value = PcPage(
            state, view.optString("text"), view.optString("way"), bar.optJSONArray("tabs").map { PcTab(it.optString("name"), it.optBoolean("on")) }, bar.optString("url"),
            bar.optBoolean("back"), bar.optBoolean("forward"), field != null, field?.optBoolean("secret") ?: false,
            bar.optJSONObject("dialog")?.let { d -> PcQuestion(d.optString("title"), d.optString("text"), d.optJSONArray("buttons")?.let { b -> List(b.length(), b::getString) }.orEmpty()) },
            picture, old.frame + 1, view.optInt("answer", old.answer),
        )
        view.optString("trouble").ifEmpty { null }?.let(repo::say)
    }

    private fun <T> JSONArray?.map(change: (JSONObject) -> T): List<T> = if (this == null) emptyList() else List(length()) { change(getJSONObject(it)) }
}
