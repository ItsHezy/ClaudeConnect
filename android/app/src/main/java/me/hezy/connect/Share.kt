package me.hezy.connect

import android.content.ClipData
import android.content.Context
import android.content.Intent
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Everything the two said, as far as it is on this phone. */
private fun written(chat: Chat, talk: Talk, events: List<Event>): String = buildString {
    append("# ").append(chat.title).append("\n")
    var day: String? = null
    for (line in lines(talk, events, tools = Tools.Text).asReversed()) {
        val m = (line as? Line.Said)?.message ?: continue
        dayLabel(m.at).takeIf { it != day }?.let {
            day = it
            append("\n---\n").append(it).append("\n")
        }
        append("\n**").append(if (m.fromClaude) "Claude" else "Du").append("** · ").append(timeLabel(m.at)).append("\n\n")
        m.file?.let { append("[").append(it.name).append("]\n\n") }
        if (m.text.isNotBlank()) append(m.text.trim()).append("\n")
    }
}

/** Hands the conversation to another app as a text file. */
suspend fun shareChat(context: Context, chat: Chat, talk: Talk, events: List<Event>) {
    val file = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "shared").apply {
            deleteRecursively()
            mkdirs()
        }
        File(dir, chat.title.replace(Regex("""[^\p{L}\p{N}._ ()-]"""), " ").replace(Regex(" +"), " ").trim(' ', '.').take(60).ifEmpty { "Chat" } + ".md").apply { writeText(written(chat, talk, events)) }
    }
    val uri = context.repo.files.uri(file)
    val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_SUBJECT, chat.title).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    intent.clipData = ClipData.newRawUri(null, uri)
    context.startActivity(Intent.createChooser(intent, null))
}
