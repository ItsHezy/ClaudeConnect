package me.hezy.connect

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** What another app hands over with "Share", or null when it is something else. */
@Suppress("DEPRECATION")
fun sharedFrom(intent: Intent): Shared? {
    if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return null
    val files = if (intent.action == Intent.ACTION_SEND) {
        listOfNotNull(if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableExtra(Intent.EXTRA_STREAM))
    } else {
        (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)).orEmpty()
    }
        // Nobody may make this app send its own files.
        .filter { it.scheme == "content" && it.authority?.startsWith(BuildConfig.APPLICATION_ID) != true }
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val about = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
    // Browsers put the page's title there and only the address into the text.
    val whole = if (about.isNotEmpty() && text.isNotEmpty() && about !in text && text.length < 2_000) "$about\n$text" else text.ifEmpty { about.takeIf { files.isEmpty() }.orEmpty() }
    return Shared(whole.take(8_000), files.take(10)).takeIf { it.text.isNotEmpty() || it.files.isNotEmpty() }
}

/** Asks which chat something from another app is for. It then waits in the text field, so nothing goes out by accident. */
@Composable
fun ShareSheet(state: AppState, shared: Shared, onPick: (String?) -> Unit, onClose: () -> Unit) = Sheet("An Claude schicken", onClose) {
    val what = when (shared.files.size) {
        0 -> shared.text
        1 -> listOf("1 Datei", shared.text).filter { it.isNotEmpty() }.joinToString(" · ")
        else -> listOf("${shared.files.size} Dateien", shared.text).filter { it.isNotEmpty() }.joinToString(" · ")
    }
    Text(
        what, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(Pocket.Card, RoundedCornerShape(12.dp)).padding(12.dp),
        color = Pocket.Dim, fontSize = 13.5.sp, lineHeight = 18.sp, maxLines = 3, overflow = TextOverflow.Ellipsis,
    )
    Entry(R.drawable.ic_plus, "Neuer Chat", tint = Pocket.Text) { onPick(null) }
    val chats = state.chats.filter { !it.hidden }.sortedByDescending { it.recent }
    if (chats.isNotEmpty()) Label("Chats")
    for (chat in chats.take(20)) Entry(null, chat.title, note = chat.project) { onPick(chat.id) }
}
