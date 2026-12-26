package me.hezy.connect

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A tool Claude used, and what came out once it is done. */
data class Did(val tool: Event, val result: Event?)

/** One line of the conversation on screen. */
sealed interface Line {
    val key: String
    val at: Long

    /** [files]: those on the PC that the text names. */
    data class Said(val message: Message, val files: List<PcFile> = emptyList()) : Line {
        override val key get() = message.cid
        override val at get() = message.at
    }

    /** Everything Claude did between two texts. */
    data class Work(val steps: List<Did>) : Line {
        override val key get() = "ev-${steps.first().tool.n}"
        override val at get() = steps.first().tool.at
    }

    data class Note(val event: Event) : Line {
        override val key get() = "ev-${event.n}"
        override val at get() = event.at
    }

    /** Claude's list of steps. [current]: it belongs to what Claude does now, or did last. */
    data class Plan(val event: Event, val steps: Steps, val current: Boolean) : Line {
        override val key get() = "ev-${event.n}"
        override val at get() = event.at
    }

    /** What Claude is writing right now. */
    data class Words(val text: String, override val at: Long) : Line {
        override val key get() = "writing"
    }
}

/** Marks what comes from the transcript on the PC. It has no delivery status. */
const val ON_PC = -1

/** Puts each list of steps below everything Claude did in that turn. Only its last state counts. */
private fun settlePlans(all: List<Line>, busy: Boolean): List<Line> {
    if (all.none { it is Line.Plan }) return all
    val turns = mutableListOf(mutableListOf<Line>())
    for (line in all) {
        if (line is Line.Said && !line.message.fromClaude) turns += mutableListOf<Line>()
        turns.last() += line
    }
    // A text in the middle of the work does not end it.
    val carried = if (busy) turns.indexOfLast { t -> t.any { it is Line.Plan } } else -1
    val moved = if (carried in 0 until turns.lastIndex) turns[carried].last { it is Line.Plan } else null
    return turns.flatMapIndexed { i, turn ->
        val last = i == turns.lastIndex
        val plan = (if (last && moved != null) moved else turn.lastOrNull { it is Line.Plan }.takeUnless { i == carried && moved != null }) as Line.Plan?
        val rest = turn.filter { it !is Line.Plan }
        if (plan == null) return@flatMapIndexed rest
        val stopped = rest.any { it is Line.Note && it.event.text == "Gestoppt" }
        // Claude leaves its last step open. It is done when the turn has ended on its own.
        val steps = if (last && busy || stopped) plan.steps
        else plan.steps.copy(items = plan.steps.items.map { if (it.state == "in_progress") it.copy(state = "completed") else it })
        rest + plan.copy(steps = steps, current = last)
    }
}

/** The messages and what Claude did in between. Newest first. */
fun lines(talk: Talk, events: List<Event>, busy: Boolean = false, writing: String? = null, tools: Tools = Tools.Short): List<Line> {
    val waiting = talk.outbox.map { Line.Said(it) }
    val words = listOfNotNull(writing?.let { Line.Words(it, System.currentTimeMillis()) })
    if (events.isEmpty()) return (talk.messages.map { Line.Said(it) } + words + waiting).asReversed()
    // The transcript starts somewhere. Older messages would stand there without what Claude did, except the text it answers first.
    val start = talk.messages.indexOfLast { !it.fromClaude && it.at <= events.first().at }.let { i -> if (i >= 0) i else talk.messages.indexOfFirst { it.at > events.first().at } }
    val said = if (start < 0) emptyList() else talk.messages.drop(start)
    // The answer at the end of a turn also arrives as a message.
    val known = said.filter { it.fromClaude }.mapTo(HashSet()) { it.text }
    val named = events.filter { it.files.isNotEmpty() }.associate { it.text to it.files }
    val results = events.filter { it.kind == "result" }.associateBy { it.id }
    // Events keep their own order, even if their times are a little off.
    var clock = 0L
    val live = events.map { e -> e.copy(at = maxOf(e.at, clock)).also { clock = it.at } }.mapNotNull { e ->
        when (e.kind) {
            "user" -> Line.Said(Message(ON_PC, false, e.text, e.at, "ev-${e.n}"))
            "text" -> if (e.text in known) null else Line.Said(Message(ON_PC, true, e.text, e.at, "ev-${e.n}"), e.files)
            "tool" -> if (tools == Tools.Text) null else Line.Work(listOf(Did(e, results[e.id])))
            "plan" -> Steps.from(e.text)?.let { Line.Plan(e, it, false) }
            "note" -> Line.Note(e)
            else -> null
        }
    }
    val all = mutableListOf<Line>()
    for (line in (said.map { Line.Said(it, if (it.fromClaude && it.file == null) named[it.text].orEmpty() else emptyList()) } + live).sortedBy { it.at }) {
        // A step ticked off in between does not break up the group.
        val at = all.indexOfLast { it !is Line.Plan }
        val last = all.getOrNull(at)
        if (line is Line.Work && last is Line.Work) all[at] = Line.Work(last.steps + line.steps) else all += line
    }
    val settled = settlePlans(all, busy)
    // The list stands below what Claude is writing.
    val plan = settled.lastOrNull().takeIf { it is Line.Plan && words.isNotEmpty() }
    return ((if (plan == null) settled else settled.dropLast(1)) + words + listOfNotNull(plan) + waiting).asReversed()
}

@Composable
fun Transcript(chat: Chat, talk: Talk, events: List<Event>, writing: String?, tools: Tools, link: Link, reachable: Boolean, onTakeOver: () -> Unit, modifier: Modifier) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    // Newest first, because the list is laid out from the bottom up.
    val busy = chat.presence == Presence.Busy
    val rows = remember(talk, events, busy, writing, tools) { lines(talk, events, busy, writing, tools) }
    val working = busy && link == Link.Online && !chat.needsOk
    val away by remember { derivedStateOf { list.firstVisibleItemIndex > 2 } }

    // New rows push the position up too, so only the user's own scrolling counts as leaving the bottom.
    var follow by remember { mutableStateOf(!away) }
    LaunchedEffect(list) {
        var dragged = false
        launch { list.interactionSource.interactions.collect { if (it is DragInteraction.Start) dragged = true } }
        snapshotFlow { list.isScrollInProgress }.collect { moving ->
            if (!moving && dragged) {
                dragged = false
                follow = !away
            }
        }
    }
    val newest = rows.firstOrNull()
    LaunchedEffect(newest?.key, working) {
        if (newest is Line.Said && !newest.message.fromClaude) follow = true
        if (newest != null && follow) list.animateScrollToItem(0)
    }

    Box(modifier.fillMaxWidth().clipToBounds()) {
        if (rows.isEmpty()) {
            Column(Modifier.align(Alignment.Center).padding(32.dp).widthIn(max = 300.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                if (chat.presence != Presence.Away || link != Link.Online) Burst(28.dp)
                else Text(
                    if (reachable) "Dein PC findet den Verlauf oder den Ordner von diesem Chat nicht mehr."
                    else "Dein PC ist gerade nicht erreichbar. Sobald er an ist, siehst du hier alles.",
                    color = Pocket.Dim, textAlign = TextAlign.Center,
                )
            }
        } else {
            LazyColumn(Modifier.fillMaxSize(), state = list, reverseLayout = true, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp)) {
                if (working) item(key = "working") { Working(rows) }
                itemsIndexed(rows, key = { _, line -> line.key }) { i, line ->
                    val older = rows.getOrNull(i + 1)
                    // Not animated: rows that are still moving would lie on top of new ones.
                    Column {
                        if (older != null && !sameDay(older.at, line.at)) DayLabel(line.at)
                        when (line) {
                            is Line.Work -> WorkLine(line, working && rows.take(i).none { it !is Line.Plan }, tools == Tools.All)
                            is Line.Note -> NoteLine(line.event.text)
                            is Line.Plan -> StepsCard(line)
                            is Line.Words -> WritingLine(line.text)
                            is Line.Said ->
                                if (line.message.fromClaude) {
                                    val ends = rows.take(i).lastOrNull { it !is Line.Plan }.let { below -> (below == null && !working) || (below is Line.Said && !below.message.fromClaude) }
                                    FromClaude(line.message, line.files, chat.id, ends)
                                } else {
                                    FromMe(line.message, chat, link, latest = line.message.id > 0 && line.message.id == talk.undelivered(chat)?.id, onTakeOver)
                                }
                        }
                    }
                }
            }
        }
        AnimatedVisibility(away && !follow, Modifier.align(Alignment.BottomCenter).padding(12.dp), enter = fadeIn(), exit = fadeOut()) {
            IconButton(
                onClick = {
                    follow = true
                    scope.launch { list.animateScrollToItem(0) }
                },
                Modifier.size(40.dp).background(Pocket.Button, CircleShape),
            ) { Icon(painterResource(R.drawable.ic_down), "Nach unten", Modifier.size(18.dp)) }
        }
    }
}

@Composable
private fun DayLabel(at: Long) =
    Text(dayLabel(at), Modifier.fillMaxWidth().padding(vertical = 14.dp), color = Pocket.Dim, fontSize = 12.sp, textAlign = TextAlign.Center)

@Composable
fun NoteLine(text: String) =
    Text(text, Modifier.fillMaxWidth().padding(vertical = 10.dp, horizontal = 24.dp), color = Pocket.Dim, fontSize = 13.sp, textAlign = TextAlign.Center)

/** Copies on a long press. Returns what to do with it. */
@Composable
fun rememberCopy(text: String): () -> Unit {
    val clipboard = LocalClipboardManager.current
    val haptics = LocalHapticFeedback.current
    return remember(text) {
        {
            if (text.isNotBlank()) {
                clipboard.setText(AnnotatedString(text))
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            }
        }
    }
}

/** [ends]: the last text of a turn, which gets the time and a button to copy it. */
@Composable
private fun FromClaude(m: Message, files: List<PcFile>, chat: String, ends: Boolean) {
    val copy = rememberCopy(m.text)
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }
    Column(Modifier.fillMaxWidth().padding(top = 10.dp).combinedClickable(interactionSource = null, indication = null, onLongClickLabel = "Kopieren", onLongClick = copy, onClick = {})) {
        m.file?.let { if (it.pc != null) PcCard(it.pc, chat, Modifier.padding(bottom = 8.dp)) else if (it.isPicture) Picture(it, Modifier.padding(bottom = 8.dp)) else FileChip(it, Pocket.Text) }
        if (m.text.isNotBlank()) Markdown(m.text)
        files.forEach { PcCard(it, chat, Modifier.padding(top = 10.dp)) }
        if (ends && m.text.isNotBlank()) {
            Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton({
                    copy()
                    copied = true
                }, Modifier.size(36.dp)) {
                    Icon(painterResource(if (copied) R.drawable.ic_check else R.drawable.ic_copy), "Kopieren", Modifier.size(17.dp), tint = Pocket.Dim)
                }
                Text(timeLabel(m.at), color = Pocket.Dim, fontSize = 12.sp)
            }
        }
    }
}

private const val LONG = 14

@Composable
private fun FromMe(m: Message, chat: Chat, link: Link, latest: Boolean, onTakeOver: () -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    var long by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(top = 18.dp, bottom = 6.dp), horizontalAlignment = Alignment.End) {
        Column(
            Modifier.padding(start = 40.dp).widthIn(max = 420.dp).clip(RoundedCornerShape(18.dp)).background(Pocket.Bubble, RoundedCornerShape(18.dp))
                .combinedClickable(onLongClickLabel = "Kopieren", onLongClick = rememberCopy(m.text), onClick = { if (long) open = !open })
                .padding(horizontal = 14.dp, vertical = 10.dp),
        ) {
            m.file?.let { if (it.isPicture) Picture(it, Modifier.padding(bottom = if (m.text.isBlank()) 0.dp else 8.dp)) else FileChip(it, Pocket.Text) }
            if (m.text.isNotBlank()) {
                Text(
                    remember(m.text) { inline(m.text) }, fontSize = 15.5.sp, lineHeight = 22.sp, letterSpacing = 0.sp,
                    maxLines = if (open) Int.MAX_VALUE else LONG, overflow = TextOverflow.Ellipsis, onTextLayout = { if (it.hasVisualOverflow) long = true },
                )
            }
            if (long) Text(if (open) "Weniger" else "Alles zeigen", Modifier.padding(top = 6.dp), color = Pocket.Dim, fontSize = 13.sp)
        }
        val state = when {
            m.id == 0 -> when {
                link == Link.Offline -> "Geht raus, sobald die Verbindung wieder da ist"
                chat.presence == Presence.Away -> "Geht raus, sobald dein PC wieder da ist"
                else -> "Wird gesendet…"
            }
            !latest || link != Link.Online -> null
            chat.info?.hold == "busy" && chat.urgent < m.id -> "Claude arbeitet gerade an etwas vom PC, deine Nachricht kommt danach dran."
            chat.info?.hold == "tasks" && chat.urgent < m.id -> "Am PC laufen noch Aufgaben im Hintergrund, deine Nachricht wartet darauf."
            chat.info?.pc == true -> "Claude liest es gleich"
            chat.presence == Presence.Busy -> "Claude liest es gleich"
            chat.presence == Presence.Ready -> "Claude wird am PC geweckt…"
            chat.presence == Presence.Away -> "Kommt an, sobald dein PC an ist"
            else -> null
        }
        if (state != null) Text(state, Modifier.padding(top = 4.dp, end = 4.dp, start = 60.dp), color = Pocket.Dim, fontSize = 12.sp, lineHeight = 16.sp, textAlign = TextAlign.End)
        if (latest && link == Link.Online && chat.info?.hold.orEmpty().isNotEmpty() && chat.urgent < m.id) {
            Pill(null, if (chat.info?.hold == "tasks") "Aufgaben beenden und sofort senden" else "Abbrechen und sofort senden", Modifier.padding(top = 4.dp), Pocket.Text, Pocket.Button, onClick = onTakeOver)
        }
    }
}

// ---- Tools

private val SHELL = setOf("Bash", "PowerShell")
private val EDITS = setOf("Edit", "Write", "MultiEdit", "NotebookEdit")
private val SEARCHES = setOf("Grep", "Glob", "WebSearch", "WebFetch", "ToolSearch")

/** "2 Dateien bearbeitet, 3 Befehle ausgeführt" */
private fun summary(steps: List<Did>): String {
    val names = steps.map { it.tool.name }
    fun some(n: Int, one: String, many: String) = when (n) {
        0 -> null
        1 -> one
        else -> "$n $many"
    }
    val edited = steps.filter { it.tool.name in EDITS }.distinctBy { it.tool.title }.size
    val read = steps.filter { it.tool.name == "Read" }.distinctBy { it.tool.title }.size
    val agents = names.count { it == "Agent" || it == "Task" }
    val rest = names.count { it !in SHELL && it !in EDITS && it !in SEARCHES && it != "Read" && it != "Agent" && it != "Task" }
    return listOfNotNull(
        some(edited, "1 Datei bearbeitet", "Dateien bearbeitet"), some(names.count { it in SHELL }, "1 Befehl ausgeführt", "Befehle ausgeführt"),
        some(read, "1 Datei gelesen", "Dateien gelesen"), some(names.count { it in SEARCHES }, "1-mal gesucht", "-mal gesucht")?.replace(" -mal", "-mal"),
        some(agents, "1 Agent gestartet", "Agenten gestartet"), some(rest, "1 Werkzeug benutzt", "Werkzeuge benutzt"),
    ).joinToString(", ")
}

/** Lines added and removed, as far as the shortened text shows them. */
private fun Event.diff(): Pair<Int, Int> = when {
    lang == "diff" -> text.lines().let { l -> l.count { it.startsWith("+") } to l.count { it.startsWith("-") } }
    name == "Write" -> text.lines().size to 0
    else -> 0 to 0
}

@Composable
fun WorkLine(work: Line.Work, active: Boolean, all: Boolean = false) {
    var open by rememberSaveable(all) { mutableStateOf(all) }
    val single = work.steps.singleOrNull()
    if (single != null) return Box(Modifier.padding(top = 4.dp)) { StepLine(single, active) }
    val failed = work.steps.count { it.result?.ok == false }
    Column(Modifier.fillMaxWidth().padding(top = 4.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = if (open) "Einklappen" else "Ausklappen") { open = !open }
                .heightIn(min = 40.dp).padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                buildAnnotatedString {
                    append(summary(work.steps))
                    if (failed > 0) withStyle(SpanStyle(color = Pocket.Red)) { append(", $failed fehlgeschlagen") }
                },
                Modifier.weight(1f, fill = false), color = Pocket.Dim, fontSize = 14.5.sp, lineHeight = 20.sp,
            )
            Icon(painterResource(R.drawable.ic_right), null, Modifier.padding(start = 4.dp).size(16.dp).rotate(if (open) 90f else 0f), tint = Pocket.Dim)
        }
        if (open) Column(Modifier.padding(start = 10.dp)) { work.steps.forEach { StepLine(it, active) } }
        // What it is at right now, without opening the group.
        else if (active) work.steps.last().takeIf { it.result == null }?.let { Column(Modifier.padding(start = 10.dp)) { StepLine(it, true) } }
    }
}

/** One tool. Tapping shows all of it and what came out. */
@Composable
private fun StepLine(step: Did, active: Boolean) {
    val (tool, result) = step
    var open by rememberSaveable(tool.n) { mutableStateOf(false) }
    val (added, removed) = remember(tool) { tool.diff() }
    val what = tool.title.ifEmpty { tool.text.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty() }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = if (open) "Einklappen" else "Ausklappen") { open = !open }
                .heightIn(min = 40.dp).padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(fontWeight = FontWeight.Medium, color = if (result?.ok == false) Pocket.Red else Pocket.Text.copy(alpha = 0.85f))) { append(tool.name) }
                    if (what.isNotEmpty()) append("  ${if (tool.name in EDITS || tool.name == "Read") what.substringAfterLast('/') else what}")
                    if (added > 0) withStyle(SpanStyle(color = Pocket.Green)) { append("  +$added") }
                    if (removed > 0) withStyle(SpanStyle(color = Pocket.Red)) { append("  −$removed") }
                },
                Modifier.weight(1f, fill = false), color = Pocket.Dim, fontSize = 14.sp, lineHeight = 20.sp, maxLines = if (open) 6 else 1, overflow = TextOverflow.Ellipsis,
            )
            if (result == null && active) Burst(13.dp, Modifier.padding(start = 8.dp))
            else Icon(painterResource(R.drawable.ic_right), null, Modifier.padding(start = 4.dp).size(15.dp).rotate(if (open) 90f else 0f), tint = Pocket.Dim)
        }
        if (open) {
            Column(Modifier.padding(bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (tool.name in EDITS || tool.name == "Read") Text(tool.title, color = Pocket.Dim, fontSize = 12.5.sp)
                if (tool.text.isNotEmpty()) CodeBlock(Part.Code(tool.lang, tool.text))
                when {
                    result == null -> Text("Noch kein Ergebnis", color = Pocket.Dim, fontSize = 13.sp)
                    result.text.isEmpty() -> Text("Fertig, ohne Ausgabe", color = Pocket.Dim, fontSize = 13.sp)
                    else -> CodeBlock(Part.Code("text", result.text), label = if (result.ok) "Ergebnis" else "Fehler")
                }
            }
        }
    }
}

/** The bottom line while Claude is busy, with the time since the last text of the user. */
@Composable
private fun Working(rows: List<Line>) {
    val since = remember(rows) { rows.firstOrNull { it is Line.Said && !it.message.fromClaude }?.at }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            now = System.currentTimeMillis()
        }
    }
    Row(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Burst(18.dp)
        val time = since?.let { now - it }?.takeIf { it in 3_000..6 * 3_600_000L }
        Text(if (time == null) "Claude arbeitet…" else "Claude arbeitet… ${span(time)}", Modifier.padding(start = 10.dp), color = Pocket.Dim, fontSize = 13.5.sp)
    }
}
