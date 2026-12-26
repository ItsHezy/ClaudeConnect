package me.hezy.connect

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

/** The command that opens the side chat, as in Claude Code. */
val BTW = Command("btw", "Side-Chat: frag etwas nebenbei, ohne den Chat zu stören")

private val ASKED = Regex("""^/btw(?:\s+(.*))?$""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))

/** What comes after "/btw", or null when this is something else. */
fun asideIn(text: String): String? = ASKED.matchEntire(text.trim())?.let { it.groupValues[1].trim() }

/** Questions beside a chat. Claude answers with everything that is in the chat, and the chat goes on without knowing about them. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SideChat(repo: Repo, state: AppState, chat: Chat, onClose: () -> Unit) = ModalBottomSheet(
    onDismissRequest = onClose, modifier = Modifier.statusBarsPadding(), sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = Pocket.Side, contentColor = Pocket.Text, tonalElevation = 0.dp,
) {
    val all = state.asides[chat.id].orEmpty()
    val scroll = rememberScrollState()
    // The newest question goes as far up as it can. Its answer is then read from the start, however long it is.
    var newest by remember { mutableIntStateOf(0) }
    LaunchedEffect(all.lastOrNull()?.id) {
        repeat(2) { withFrameNanos {} } // Until it has its place.
        scroll.animateScrollTo(newest)
    }
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Side-Chat", Modifier.semantics { heading() }, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            Text(chat.title, color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (all.isNotEmpty()) IconButton({ repo.dropAsides(chat.id) }) { Icon(painterResource(R.drawable.ic_trash), "Side-Chat leeren", Modifier.size(19.dp), tint = Pocket.Dim) }
    }
    Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(scroll).padding(horizontal = 20.dp).padding(bottom = 14.dp)) {
        if (all.isEmpty()) {
            Text(
                "Claude kennt hier den ganzen Chat und antwortet dir nebenbei. Der Chat selbst läuft weiter und bekommt nichts davon mit. Befehle ausführen oder Dateien ändern geht hier nicht.",
                Modifier.padding(vertical = 14.dp), color = Pocket.Dim, fontSize = 14.5.sp, lineHeight = 21.sp,
            )
        }
        all.forEach { one ->
            val place = if (one === all.last()) Modifier.onPlaced { newest = it.positionInParent().y.roundToInt() } else Modifier
            Exchange(one, place) { repo.aside(chat.id, one.question, again = one.id) }
        }
    }
    Composer(
        hint = if (all.isEmpty()) "Frag etwas zum Chat" else "Frag weiter", controls = null, canStop = false, onStop = {}, commands = emptyList(), onCommand = {},
        enabled = all.none { it.waits }, enterSends = state.options.enterSends, speech = state.options.speech, onSpeech = { speech -> repo.setOptions { it.copy(speech = speech) } },
    ) { text, _ -> repo.aside(chat.id, asideIn(text) ?: text) }
}

/** A question and what came back. */
@Composable
private fun Exchange(one: Aside, modifier: Modifier, onAgain: () -> Unit) = Column(modifier.fillMaxWidth()) {
    Text(
        one.question,
        Modifier.align(Alignment.End).padding(top = 16.dp, bottom = 4.dp, start = 40.dp).widthIn(max = 420.dp).clip(RoundedCornerShape(18.dp)).background(Pocket.Bubble, RoundedCornerShape(18.dp))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        fontSize = 15.5.sp, lineHeight = 22.sp,
    )
    when {
        one.answer != null -> Markdown(
            one.answer, Modifier.fillMaxWidth().padding(top = 8.dp).combinedClickable(interactionSource = null, indication = null, onLongClickLabel = "Kopieren", onLongClick = rememberCopy(one.answer), onClick = {}),
        )
        one.problem != null -> {
            Text(one.problem, Modifier.padding(top = 8.dp), color = Pocket.Red, fontSize = 14.5.sp, lineHeight = 20.sp)
            TextButton(onAgain) { Text("Nochmal fragen", color = Pocket.AccentText) }
        }
        else -> Row(Modifier.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Burst(17.dp)
            Text("Claude überlegt…", Modifier.padding(start = 10.dp), color = Pocket.Dim, fontSize = 13.5.sp)
        }
    }
}

/** The way back into a side chat that was closed. */
@Composable
fun SideChatLine(last: Aside, onOpen: () -> Unit, onDrop: () -> Unit) = Row(
    Modifier.fillMaxWidth().padding(horizontal = 10.dp).padding(top = 6.dp).clip(RoundedCornerShape(12.dp)).background(Pocket.Side, RoundedCornerShape(12.dp))
        .clickable(onClickLabel = "Side-Chat öffnen", onClick = onOpen).heightIn(min = 44.dp).padding(start = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    if (last.waits) Burst(16.dp) else Icon(painterResource(R.drawable.ic_aside), null, Modifier.size(18.dp), tint = Pocket.Dim)
    Text("Side-Chat", Modifier.padding(start = 10.dp), fontSize = 14.sp, fontWeight = FontWeight.Medium)
    Text(
        if (last.waits) "Claude überlegt…" else last.question.replace(Regex("""\s+"""), " "), Modifier.weight(1f).padding(start = 8.dp),
        color = Pocket.Dim, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
    )
    IconButton(onDrop) { Icon(painterResource(R.drawable.ic_close), "Side-Chat verwerfen", Modifier.size(17.dp), tint = Pocket.Dim) }
}
