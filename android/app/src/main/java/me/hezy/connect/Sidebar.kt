package me.hezy.connect

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.IOException
import kotlinx.coroutines.delay

/** The list on the left: new chat, search, usage and all chats by project. */
@Composable
fun Sidebar(repo: Repo, state: AppState, onOpen: (String?) -> Unit, onUsage: () -> Unit, onSettings: () -> Unit, onRename: (Chat) -> Unit, onPutAway: (Chat) -> Unit, onMute: (Chat) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    var showHidden by rememberSaveable { mutableStateOf(false) }
    val fits = state.chats.filter { query.isBlank() || it.title.contains(query.trim(), true) || it.project.contains(query.trim(), true) }
    // A hidden chat comes back when something waits there.
    val (away, seen) = fits.partition { it.hidden && !it.needsOk && it.presence != Presence.Busy }
    val pinned = seen.filter { it.starred }
    val groups = remember(seen) { seen.filterNot { it.starred }.groupBy { it.project.ifEmpty { "Ohne Projekt" } }.toList() }
    val reachable = state.reachable
    // The chats themselves lie on the PC, so it looks through them. Not at every letter.
    val found by produceState<Loaded<Found>>(Loaded.Wait, query.trim()) {
        value = Loaded.Wait
        if (query.trim().length < 2) return@produceState
        delay(500)
        value = try {
            Loaded.Got(repo.search(query.trim()))
        } catch (e: IOException) {
            Loaded.Failed(repo.reason(e))
        }
    }

    ModalDrawerSheet(Modifier.fillMaxWidth(0.86f), drawerContainerColor = Pocket.Side, drawerContentColor = Pocket.Text, drawerTonalElevation = 0.dp) {
        Row(Modifier.padding(start = 20.dp, end = 12.dp, top = 14.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(R.drawable.ic_clawd), null, Modifier.size(30.dp), tint = Color.Unspecified)
            Text("Claude Code", Modifier.padding(start = 10.dp).semantics { heading() }, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        }
        LazyColumn(Modifier.weight(1f).padding(horizontal = 8.dp)) {
            item(key = "new") { Entry(R.drawable.ic_plus, "Neu", tint = Pocket.Text) { onOpen(null) } }
            item(key = "search") { Search(query) { query = it } }
            item(key = "usage") { Entry(R.drawable.ic_usage, "Nutzung", onClick = onUsage) }
            if (pinned.isNotEmpty()) {
                item(key = "pinned") { Label("Angepinnt") }
                items(pinned, key = { it.id }) { ChatRow(it, state, onOpen, onRename, onPutAway, onMute) }
            }
            groups.forEach { (project, chats) ->
                item(key = "project $project") { Label(project) }
                items(chats, key = { it.id }) { ChatRow(it, state, onOpen, onRename, onPutAway, onMute) }
            }
            if (state.chats.isEmpty()) item(key = "none") { Hint("Noch keine Chats. Starte oben einen neuen, oder öffne Claude Code am PC.") }
            else if (fits.isEmpty()) item(key = "none") { Hint("Kein Chat heißt so.") }
            if (away.isNotEmpty()) {
                item(key = "hidden") { Entry(null, "Ausgeblendet (${away.size})", color = Pocket.Dim) { showHidden = !showHidden } }
                if (showHidden) items(away, key = { it.id }) { ChatRow(it, state, onOpen, onRename, onPutAway, onMute) }
            }
            val words = query.trim()
            if (words.length >= 2) {
                item(key = "said") { Label("In den Nachrichten") }
                when (val now = found) {
                    is Loaded.Wait -> item(key = "looking") { Loading("Suche auf deinem PC…") }
                    is Loaded.Failed -> item(key = "looking") { Hint(now.why) }
                    is Loaded.Got -> {
                        val hits = now.value.hits.filter { hit -> state.chat(hit.chat) != null }
                        if (hits.isEmpty()) item(key = "looking") { Hint("Nichts gefunden zu „$words“.") }
                        items(hits.size, key = { "hit $it" }) { i -> HitRow(hits[i], words, state.chat(hits[i].chat)?.title.orEmpty()) { onOpen(hits[i].chat) } }
                        if (now.value.more) item(key = "more") { Hint("Es gibt noch mehr. Schreib ein Wort dazu.") }
                    }
                }
            }
        }
        HorizontalDivider(color = Pocket.Line)
        Entry(
            R.drawable.ic_settings, "Einstellungen", Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            note = when {
                state.link == Link.Offline -> if (state.online) "Server nicht erreichbar" else "Kein Internet"
                state.link == Link.Connecting -> "Verbinde…"
                reachable -> "PC verbunden"
                else -> "PC nicht erreichbar"
            },
            end = { Box(Modifier.size(8.dp).background(if (reachable) Pocket.Green else Pocket.Dim, CircleShape)) },
            onClick = onSettings,
        )
    }
}

@Composable
private fun Search(query: String, onChange: (String) -> Unit) = Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Icon(painterResource(R.drawable.ic_search), null, Modifier.padding(end = 12.dp).size(20.dp), tint = Pocket.Dim)
    BasicTextField(
        query, onChange, Modifier.weight(1f), singleLine = true, textStyle = TextStyle(color = Pocket.Text, fontSize = 15.sp), cursorBrush = SolidColor(Pocket.Accent),
        decorationBox = { field ->
            Box(Modifier.heightIn(min = 40.dp), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) Text("Suchen", color = Pocket.Text, fontSize = 15.sp)
                field()
            }
        },
    )
}

/** A place where the words were said. */
@Composable
private fun HitRow(hit: Hit, words: String, title: String, onClick: () -> Unit) = Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 12.dp, vertical = 7.dp),
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontSize = 14.sp, lineHeight = 19.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(timeLabel(hit.at), Modifier.padding(start = 8.dp), color = Pocket.Dim, fontSize = 12.sp)
    }
    val said = (if (hit.fromClaude) "" else "Du: ") + hit.text
    val at = said.indexOf(words, ignoreCase = true)
    Text(
        AnnotatedString(said, if (at < 0) emptyList() else listOf(AnnotatedString.Range(SpanStyle(color = Pocket.Text, fontWeight = FontWeight.SemiBold), at, at + words.length))),
        color = Pocket.Dim, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 3, overflow = TextOverflow.Ellipsis,
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ChatRow(chat: Chat, state: AppState, onOpen: (String?) -> Unit, onRename: (Chat) -> Unit, onPutAway: (Chat) -> Unit, onMute: (Chat) -> Unit) {
    val selected = chat.id == state.current
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(if (selected) Pocket.Selected else Color.Transparent, RoundedCornerShape(10.dp))
                .combinedClickable(onLongClickLabel = "Mehr", onLongClick = { menu = true }) { onOpen(chat.id) }
                .semantics { this.selected = selected }.heightIn(min = 46.dp).padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                chat.title, Modifier.weight(1f), fontSize = 15.sp, lineHeight = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                color = if (chat.unread || selected || chat.needsOk) Pocket.Text else Pocket.Text.copy(alpha = 0.82f),
                fontWeight = if (chat.unread) FontWeight.SemiBold else FontWeight.Normal,
            )
            if (chat.id in state.options.muted) Icon(painterResource(R.drawable.ic_bell_off), "Stumm", Modifier.padding(start = 8.dp).size(14.dp), tint = Pocket.Dim)
            if (chat.needsOk) Text("Wartet auf dich", Modifier.padding(start = 8.dp), color = Pocket.Amber, fontSize = 12.sp)
            // Always the same room, so the signs of all chats stand in one line.
            else Box(Modifier.padding(start = 8.dp).size(20.dp), contentAlignment = Alignment.Center) {
                if (chat.presence == Presence.Busy) Burst(18.dp, Modifier.semantics { contentDescription = "Arbeitet" })
                else if (chat.unread) UnreadDot()
            }
        }
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(12.dp), containerColor = Pocket.Card) {
            DropdownMenuItem({ Text(if (chat.id in state.options.muted) "Nicht mehr stumm" else "Stumm schalten") }, onClick = {
                menu = false
                onMute(chat)
            })
            if (chat.own) DropdownMenuItem({ Text("Umbenennen") }, onClick = {
                menu = false
                onRename(chat)
            })
            DropdownMenuItem({ Text(if (chat.own) "Archivieren" else if (chat.hidden) "Wieder zeigen" else "Ausblenden") }, onClick = {
                menu = false
                onPutAway(chat)
            })
        }
    }
}

@Composable
fun UnreadDot(modifier: Modifier = Modifier) =
    Box(modifier.size(8.dp).background(Pocket.Blue, CircleShape).semantics { contentDescription = "Ungelesen" })

/** What the chat is doing, in two or three words. */
val Chat.status
    get() = when {
        needsOk -> "Wartet auf dich"
        presence == Presence.Busy -> "Arbeitet"
        presence == Presence.Away -> "Nicht erreichbar"
        else -> "Bereit"
    }
