package me.hezy.connect

import java.util.Calendar
import org.json.JSONArray
import org.json.JSONObject

/** How much of Claude's tools a chat shows. */
enum class Tools { Text, Short, All }

/** What the user has set for the app on this phone. Stays when the phone is unpaired. */
data class Options(
    /** Notify when Claude answers, and when a prompt, plan or question waits. */
    val answers: Boolean = true, val asks: Boolean = true,
    /** Notifications show what was written. */
    val preview: Boolean = true,
    /** In quiet hours notifications come without sound. Minutes since midnight. */
    val quiet: Boolean = false, val quietFrom: Int = 22 * 60, val quietTo: Int = 7 * 60,
    val muted: Set<String> = emptySet(),
    val textSize: Float = 1f,
    val tools: Tools = Tools.Short,
    val enterSends: Boolean = false,
    /** The language of dictation, as in "de-DE". */
    val speech: String = "de-DE",
    /** Notify about what was started at the PC: "away" (nobody is there), "always" or "never". The PC decides, this is what it last said. */
    val pcDone: String = "away",
    /** Texts reach Claude while it works. Otherwise they wait until it is done. */
    val interrupt: Boolean = true,
    /** Keeps the screen on while Claude works in the chat on it. */
    val stayAwake: Boolean = false,
    /** Asks for fingerprint or PIN after so many minutes away. */
    val lock: Boolean = false, val lockAfter: Int = 1,
) {
    fun isQuiet(at: Calendar = Calendar.getInstance()): Boolean {
        if (!quiet) return false
        val now = at.get(Calendar.HOUR_OF_DAY) * 60 + at.get(Calendar.MINUTE)
        // The night usually goes past midnight.
        return if (quietFrom <= quietTo) now in quietFrom until quietTo else now >= quietFrom || now < quietTo
    }

    fun toJson(): JSONObject = JSONObject().put("answers", answers).put("asks", asks).put("preview", preview).put("quiet", quiet)
        .put("quietFrom", quietFrom).put("quietTo", quietTo).put("muted", JSONArray(muted.toList())).put("textSize", textSize.toDouble()).put("tools", tools.name)
        .put("enterSends", enterSends).put("speech", speech).put("pcDone", pcDone).put("interrupt", interrupt).put("stayAwake", stayAwake).put("lock", lock).put("lockAfter", lockAfter)

    companion object {
        fun from(json: JSONObject) = Options().let { d ->
            Options(
                json.optBoolean("answers", d.answers), json.optBoolean("asks", d.asks), json.optBoolean("preview", d.preview), json.optBoolean("quiet", d.quiet),
                json.optInt("quietFrom", d.quietFrom), json.optInt("quietTo", d.quietTo), json.optJSONArray("muted").strings().toSet(),
                json.optDouble("textSize", 1.0).toFloat().coerceIn(0.8f, 1.5f), Tools.entries.find { it.name == json.optString("tools") } ?: d.tools,
                json.optBoolean("enterSends", d.enterSends), json.optString("speech").ifEmpty { d.speech }, json.optString("pcDone").ifEmpty { d.pcDone }, json.optBoolean("interrupt", d.interrupt), json.optBoolean("stayAwake", d.stayAwake),
                json.optBoolean("lock", d.lock), json.optInt("lockAfter", d.lockAfter),
            )
        }
    }
}
