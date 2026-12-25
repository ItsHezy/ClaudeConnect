package me.hezy.connect

import android.content.Intent
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the panel can do besides showing things. */
class PanelActions(
    val onRename: () -> Unit, val onPutAway: () -> Unit, val onModel: () -> Unit, val onMode: () -> Unit, val onContext: () -> Unit,
    val onAgent: (Agent) -> Unit, val onTask: (Task) -> Unit, val onShare: () -> Unit, val onFiles: () -> Unit,
)

/** Lists stay this short until the user asks for all of it. */
private const val FEW = 2

/**
 * What the PC app shows to the right of a chat: surroundings, plan, subagents, background tasks, changed files and commits. And the browser,
 * which gets the whole screen.
 */
@Composable
fun BoxScope.SidePanel(open: Boolean, repo: Repo, state: AppState, chat: Chat, actions: PanelActions, onClose: () -> Unit) {
    var browser by rememberSaveable { mutableStateOf(false) }
    // On its side a phone has no room for so many rows.
    val low = browser && LocalConfiguration.current.screenHeightDp < 480
    BackHandler(open, onClose)
    LaunchedEffect(open) { if (open) repo.browser.wake() }
    AnimatedVisibility(open, Modifier.matchParentSize(), enter = fadeIn(), exit = fadeOut()) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.5f)).pointerInput(Unit) { detectTapGestures { onClose() } })
    }
    AnimatedVisibility(open, Modifier.align(Alignment.CenterEnd), enter = slideInHorizontally { it }, exit = slideOutHorizontally { it }) {
        Column(
            Modifier.fillMaxHeight().then(if (browser) Modifier.fillMaxWidth() else Modifier.fillMaxWidth(0.9f).widthIn(max = 440.dp)).background(Pocket.Side)
                .pointerInput(Unit) { detectTapGestures {} }.systemBarsPadding().imePadding(),
        ) {
            if (!low) Row(Modifier.fillMaxWidth().height(56.dp).padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                PanelTab(R.drawable.ic_panel, "Übersicht", !browser) { browser = false }
                PanelTab(R.drawable.ic_globe, "Browser", browser) { browser = true }
                Spacer(Modifier.weight(1f))
                IconButton(onClose) { Icon(painterResource(R.drawable.ic_close), "Schließen", Modifier.size(20.dp), tint = Pocket.Dim) }
            }
            if (browser) {
                state.notice?.let { Notice(it, repo::dismissNotice) }
                BrowserPane(repo, low, onClose, Modifier.weight(1f))
            } else {
                Text(
                    chat.title, Modifier.padding(horizontal = 20.dp, vertical = 4.dp).semantics { heading() }, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                PanelList(repo, state, chat, actions, onClose, Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun PanelTab(icon: Int, name: String, on: Boolean, onClick: () -> Unit) = Row(
    Modifier.padding(end = 4.dp).clip(RoundedCornerShape(10.dp)).background(if (on) Pocket.Button else Color.Transparent, RoundedCornerShape(10.dp))
        .selectable(on, role = Role.Tab, onClick = onClick).height(40.dp).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Icon(painterResource(icon), null, Modifier.size(17.dp), tint = if (on) Pocket.Text else Pocket.Dim)
    Text(name, Modifier.padding(start = 8.dp), color = if (on) Pocket.Text else Pocket.Dim, fontSize = 14.5.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1)
}

/** The panel hides the line where such words usually are. */
@Composable
private fun Notice(text: String, onDone: () -> Unit) {
    LaunchedEffect(text) {
        delay(6_000)
        onDone()
    }
    Text(
        text, Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(Color(0xFF3A2A20), RoundedCornerShape(12.dp))
            .clickable(onClickLabel = "Ausblenden", onClick = onDone).padding(horizontal = 14.dp, vertical = 10.dp),
        color = Color(0xFFF3DCCB), fontSize = 14.sp, lineHeight = 19.sp,
    )
}

@Composable
private fun PanelList(repo: Repo, state: AppState, chat: Chat, actions: PanelActions, onClose: () -> Unit, modifier: Modifier) {
    val panel = state.panels[chat.id]
    val info = chat.info
    // Which of the long lists are open.
    var open by rememberSaveable(chat.id) { mutableStateOf(emptyList<String>()) }
    fun flip(name: String) {
        open = if (name in open) open - name else open + name
    }
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(1000)
            value = System.currentTimeMillis()
        }
    }

    LazyColumn(modifier.padding(horizontal = 8.dp), contentPadding = PaddingValues(bottom = 20.dp)) {
        /** A list with its title. Only the first few, and a small arrow for the rest. */
        fun <T> part(name: String, title: String, all: List<T>, total: Int, key: (T) -> String, side: @Composable RowScope.() -> Unit = {}, row: @Composable (T) -> Unit) {
            item(key = name) { Title(title, side) }
            items(if (name in open) all else all.take(FEW), key = { "$name ${key(it)}" }) { row(it) }
            if (total > FEW) item(key = "$name more") { More(name in open, total - FEW) { flip(name) } }
        }

        item { Title("Umgebung") }
        item { Fact(R.drawable.ic_computer, if (info?.pc == true) "Am PC offen" else "Lokal", chat.status) }
        (panel?.folder ?: info?.folder)?.takeIf { it.isNotEmpty() }?.let { item { Fact(R.drawable.ic_folder, it.substringAfterLast('\\').substringAfterLast('/').ifEmpty { it }, it) } }
        (panel?.branch?.ifEmpty { null } ?: info?.branch)?.takeIf { it.isNotEmpty() }?.let { item { Fact(R.drawable.ic_branch, it, "") } }
        item { Entry(R.drawable.ic_save, "Dateien aufs Handy laden", note = "Videos, Bilder und alles andere vom PC", onClick = actions.onFiles) }
        if (info != null) {
            item {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val name = state.about?.models?.find { it.id == info.model.substringBefore('[') }?.name ?: modelName(info.model)
                    Pill(null, listOf(name, effortName(info.effort)).filter { it.isNotEmpty() }.joinToString(" · "), color = Pocket.Text, back = Pocket.Card, onClick = actions.onModel)
                    val mode = modeOf(info.mode)
                    Pill(mode.icon, mode.short, color = if (info.mode == "bypassPermissions") Pocket.Amber else Pocket.Text, back = Pocket.Card, onClick = actions.onMode)
                }
            }
            if (info.max > 0) item {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Kontextfenster zeigen", onClick = actions.onContext).padding(horizontal = 12.dp, vertical = 9.dp)) {
                    Row(Modifier.padding(bottom = 7.dp)) {
                        Text("Kontext", Modifier.weight(1f), color = Pocket.Dim, fontSize = 13.sp)
                        Text("${tokens(info.used)} von ${tokens(info.max)}", color = Pocket.Dim, fontSize = 13.sp)
                    }
                    Bar(info.fill, if (info.fill > 0.8f) Pocket.Amber else Pocket.Text)
                }
            }
        }

        if (panel == null) item { Waiting(state) }
        else {
            // Claude leaves its last step open. It is done when Claude is.
            val plan = if (chat.presence == Presence.Busy) panel.plan else panel.plan.map { if (it.state == "in_progress") it.copy(state = "completed") else it }
            if (plan.isNotEmpty()) {
                item(key = "plan") { Title("Schritte · ${plan.count { it.state == "completed" }} von ${plan.size}") }
                // Where Claude is matters more than what is done.
                val at = plan.indexOfFirst { it.state != "completed" }.let { if (it < 0) plan.size else it }
                val from = (at - 1).coerceIn(0, (plan.size - 4).coerceAtLeast(0))
                items(if ("plan" in open) plan else plan.drop(from).take(4)) { StepRow(it, Modifier.padding(horizontal = 12.dp)) }
                if (plan.size > 4) item(key = "plan more") { More("plan" in open, plan.size - 4) { flip("plan") } }
            }
            if (panel.agents.isNotEmpty()) {
                val busy = panel.agents.count { it.running }
                part("agents", "Subagents", panel.agents.sortedByDescending { it.running }, panel.agentsTotal, { it.id }, side = {
                    Text(if (busy > 0) "$busy aktiv" else "${panel.agentsTotal}", color = if (busy > 0) Pocket.AccentText else Pocket.Dim, fontSize = 13.sp)
                }) { AgentRow(it, now) { actions.onAgent(it) } }
            }
            // Subagents have their own list.
            val tasks = panel.tasks.filter { t -> panel.agents.none { it.id == t.id } }
            if (tasks.isNotEmpty()) {
                part("tasks", "Hintergrundaufgaben", tasks, tasks.size, { it.id }, side = {
                    val busy = tasks.count { it.state == "running" }
                    val failed = tasks.count { it.state == "failed" }
                    if (busy > 0) Text("$busy aktiv", color = Pocket.AccentText, fontSize = 13.sp)
                    if (failed > 0) Text("$failed fehlgeschlagen", Modifier.padding(start = 10.dp), color = Pocket.Red, fontSize = 13.sp)
                }) { task ->
                    TaskRow(task, now, onOpen = { actions.onTask(task) }, onStop = if (task.state == "running") ({ repo.scope.launch { repo.stopTask(chat.id, task.id) } }) else null)
                }
            }
            if (panel.later || panel.files.isEmpty()) {
                item(key = "files") { Title("Änderungen") }
                item { Hint(if (panel.later) "Lade vom PC…" else if (panel.fromGit) "Nichts geändert, alles ist committet." else "Claude hat hier zuletzt keine Dateien geändert.") }
            } else {
                part("files", "Änderungen", panel.files, panel.total, { it.path }, side = {
                    Text("+${panel.files.sumOf { it.add }}", color = Pocket.Green, fontSize = 13.sp)
                    Text("−${panel.files.sumOf { it.del }}", Modifier.padding(start = 8.dp), color = Pocket.Red, fontSize = 13.sp)
                }) { ChangedFile(it) }
                if ("files" in open && panel.total > panel.files.size) item { Hint("und ${panel.total - panel.files.size} weitere Dateien") }
            }
            if (panel.commits.isNotEmpty()) part("commits", "Commits", panel.commits, panel.commits.size, { it.id }) { CommitRow(it, now) }
        }

        item { HorizontalDivider(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), color = Pocket.Line) }
        if (panel?.fromGit == true && panel.files.isNotEmpty()) {
            item {
                Entry(R.drawable.ic_commit, "Änderungen committen") {
                    repo.scope.launch { repo.send(chat.id, "Committe die Änderungen.") }
                    onClose()
                }
            }
        }
        if ((info?.used ?: 0) > 0) {
            item {
                Entry(R.drawable.ic_shrink, "Unterhaltung verdichten", note = "Macht Platz im Kontextfenster") {
                    repo.scope.launch { repo.send(chat.id, "/compact") }
                    onClose()
                }
            }
        }
        val muted = chat.id in state.options.muted
        item {
            Entry(if (muted) R.drawable.ic_bell else R.drawable.ic_bell_off, if (muted) "Benachrichtigungen wieder einschalten" else "Chat stumm schalten") { repo.mute(chat.id, !muted) }
        }
        item { Entry(R.drawable.ic_share, "Verlauf teilen", onClick = actions.onShare) }
        if (chat.own) item { Entry(R.drawable.ic_edit, "Umbenennen", onClick = actions.onRename) }
        item { Entry(R.drawable.ic_close, if (chat.own) "Archivieren" else if (chat.hidden) "Wieder in der Liste zeigen" else "Aus der Liste ausblenden", onClick = actions.onPutAway) }
    }
}

/** The title of a part, with numbers on the right. */
@Composable
private fun Title(text: String, side: @Composable RowScope.() -> Unit = {}) = Row(
    Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 18.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Text(text, Modifier.weight(1f).semantics { heading() }, color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.Medium)
    side()
}

/** The small arrow below a list that has more. */
@Composable
private fun More(open: Boolean, rest: Int, onClick: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick).heightIn(min = 40.dp).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(17.dp).rotate(if (open) 180f else 0f), tint = Pocket.Dim)
    Text(if (open) "Weniger" else "$rest weitere", Modifier.padding(start = 10.dp), color = Pocket.Dim, fontSize = 13.sp)
}

@Composable
private fun AgentRow(agent: Agent, now: Long, onOpen: () -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Verlauf zeigen", onClick = onOpen).heightIn(min = 52.dp).padding(horizontal = 12.dp, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
        if (agent.running) Burst(17.dp) else Icon(painterResource(R.drawable.ic_agent), null, Modifier.size(18.dp), tint = if (agent.state == "failed") Pocket.Red else Pocket.Dim)
    }
    Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
        Text(agent.name, fontSize = 14.5.sp, lineHeight = 19.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(
            if (agent.running && agent.last.isNotEmpty()) agent.last else agent.about, color = if (agent.state == "failed") Pocket.Red else Pocket.Dim,
            fontSize = 12.5.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
    Text(span((if (agent.end > 0) agent.end else now) - agent.at), color = Pocket.Dim, fontSize = 12.5.sp)
}

/** "Explore · Haiku 5.5 · 17 Werkzeuge" */
private val Agent.about
    get() = listOfNotNull(
        when (state) {
            "failed" -> "Fehlgeschlagen"
            "stopped" -> "Beendet"
            else -> null
        },
        type.takeIf { it.isNotEmpty() && it != "general-purpose" }, model.takeIf { it.isNotEmpty() }?.let(::modelName),
        if (tools == 1) "1 Werkzeug" else "$tools Werkzeuge",
    ).joinToString(" · ")

@Composable
private fun CommitRow(commit: Commit, now: Long) = Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
    Icon(painterResource(R.drawable.ic_commit), null, Modifier.size(18.dp), tint = Pocket.Dim)
    Column(Modifier.weight(1f).padding(start = 12.dp, end = 8.dp)) {
        Text(commit.title, fontSize = 14.5.sp, lineHeight = 19.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text("${commit.id} · vor ${span(now - commit.at)}", color = Pocket.Dim, fontSize = 12.5.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    if (commit.add > 0) Text("+${commit.add}", color = Pocket.Green, fontSize = 13.sp)
    if (commit.del > 0) Text("−${commit.del}", Modifier.padding(start = 8.dp), color = Pocket.Red, fontSize = 13.sp)
}

/** Asks the PC again and again while [running]. Returns what it said last, and why it did not. */
@Composable
private fun <T> following(key: Any, running: Boolean, get: suspend () -> T): Pair<T?, String?> {
    val busy by rememberUpdatedState(running)
    val got by produceState<Pair<T?, String?>>(null to null, key) {
        while (true) {
            value = try {
                get() to null
            } catch (e: IOException) {
                value.first to if (e is Repo.Refused) e.message else "Der Server ist gerade nicht erreichbar."
            }
            // Once more after the end, for the last lines.
            val last = !busy
            delay(2_000)
            if (last) break
        }
    }
    return got
}

/** What a subagent does, step by step. Only one that runs in the background can be stopped alone. */
@Composable
fun AgentSheet(repo: Repo, chat: String, agent: Agent, inBackground: Boolean, onClose: () -> Unit) = Sheet(agent.name, onClose) {
    val (got, problem) = following(agent.id, agent.running) { repo.agent(chat, agent.id) }
    Hint(agent.about + if (agent.at > 0) " · ${span((if (agent.end > 0) agent.end else System.currentTimeMillis()) - agent.at)}" else "", Modifier.padding(bottom = 4.dp))
    if (got == null) Hint(problem ?: "Lade vom PC…")
    else Column(Modifier.padding(horizontal = 12.dp)) {
        if (got.second) Text("Frühere Schritte sind hier ausgelassen.", color = Pocket.Dim, fontSize = 13.sp)
        val rows = remember(got) { lines(Talk(), got.first, agent.running).asReversed() }
        rows.forEachIndexed { i, line ->
            when (line) {
                is Line.Work -> WorkLine(line, agent.running && i == rows.lastIndex, all = true)
                is Line.Note -> NoteLine(line.event.text)
                is Line.Plan -> StepsCard(line)
                is Line.Said ->
                    if (line.message.fromClaude) Markdown(line.message.text, Modifier.padding(top = 10.dp))
                    else Folded(line.message.text)
                is Line.Words -> {}
            }
        }
        if (agent.running) Row(Modifier.padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Burst(17.dp)
            Text("Arbeitet…", Modifier.padding(start = 10.dp), color = Pocket.Dim, fontSize = 13.5.sp)
        }
    }
    if (agent.running && inBackground) Entry(R.drawable.ic_stop, "Subagent beenden", Modifier.padding(top = 8.dp)) {
        repo.scope.launch { repo.stopTask(chat, agent.id) }
        onClose()
    }
}

/** The task an agent got, which is often long. */
@Composable
private fun Folded(text: String) {
    var open by rememberSaveable { mutableStateOf(false) }
    Text(
        text, Modifier.fillMaxWidth().padding(vertical = 8.dp).clip(RoundedCornerShape(14.dp)).background(Pocket.Bubble, RoundedCornerShape(14.dp)).clickable { open = !open }.padding(12.dp),
        fontSize = 14.sp, lineHeight = 20.sp, maxLines = if (open) Int.MAX_VALUE else 4, overflow = TextOverflow.Ellipsis,
    )
}

/** What a command in the background has written. */
@Composable
fun TaskSheet(repo: Repo, chat: String, task: Task, onClose: () -> Unit) = Sheet(task.name, onClose) {
    val running = task.state == "running"
    val (got, problem) = following(task.id, running) { repo.output(chat, task.id) }
    Hint(
        when (task.state) {
            "running" -> "Läuft seit ${span(System.currentTimeMillis() - task.at)}"
            "failed" -> "Fehlgeschlagen"
            "stopped" -> "Beendet"
            else -> "Fertig"
        },
        Modifier.padding(bottom = 4.dp),
    )
    when {
        got == null -> Hint(problem ?: "Lade vom PC…")
        got.isBlank() -> Hint("Noch keine Ausgabe.")
        // The end is what counts.
        else -> CodeBlock(Part.Code("text", got.lines().takeLast(200).joinToString("\n")), Modifier.padding(horizontal = 8.dp), back = Pocket.Back, label = "Ausgabe", wrap = true, whole = true)
    }
    if (running) Entry(R.drawable.ic_stop, "Aufgabe beenden") {
        repo.scope.launch { repo.stopTask(chat, task.id) }
        onClose()
    }
}

@Composable
private fun Waiting(state: AppState) {
    var late by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(20_000)
        late = true
    }
    Hint(if (late || state.link == Link.Offline) "Dein PC antwortet nicht. Er muss an sein." else "Lade vom PC…")
}

@Composable
private fun Fact(icon: Int, value: String, note: String) = Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
    Icon(painterResource(icon), null, Modifier.size(19.dp), tint = Pocket.Dim)
    Column(Modifier.padding(start = 12.dp)) {
        Text(value, fontSize = 14.5.sp, lineHeight = 19.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (note.isNotEmpty()) Text(note, color = Pocket.Dim, fontSize = 12.5.sp, lineHeight = 16.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun TaskRow(task: Task, now: Long, onOpen: () -> Unit, onStop: (() -> Unit)?) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = !task.agent, onClickLabel = "Ausgabe zeigen", onClick = onOpen).heightIn(min = 46.dp).padding(start = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Icon(painterResource(if (task.agent) R.drawable.ic_agent else R.drawable.ic_terminal), null, Modifier.size(18.dp), tint = if (task.state == "failed") Pocket.Red else Pocket.Dim)
    Text(task.name, Modifier.weight(1f).padding(horizontal = 12.dp), fontSize = 14.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(
        if (task.end == 0L && task.state != "running") "" else span((if (task.end > 0) task.end else now) - task.at), Modifier.padding(end = if (onStop == null) 12.dp else 0.dp),
        color = Pocket.Dim, fontSize = 12.5.sp,
    )
    if (onStop != null) IconButton(onStop, Modifier.size(44.dp)) { Icon(painterResource(R.drawable.ic_stop), "Beenden", Modifier.size(16.dp), tint = Pocket.Dim) }
}

@Composable
private fun ChangedFile(file: Change) {
    val colors = MaterialTheme.colorScheme
    var open by rememberSaveable { mutableStateOf(false) }
    val folder = file.path.substringBeforeLast('/', "")
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().clickable(onClickLabel = if (open) "Einklappen" else "Änderungen zeigen") { open = !open }
                .heightIn(min = 52.dp).padding(horizontal = 12.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(file.path.substringAfterLast('/'), fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val about = listOf(when (file.kind) { "new" -> "neu"; "deleted" -> "gelöscht"; else -> "" }, folder).filter { it.isNotEmpty() }.joinToString(" · ")
                if (about.isNotEmpty()) {
                    Text(about, color = colors.onSurfaceVariant, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (file.add > 0) Text("+${file.add}", Modifier.padding(start = 8.dp), color = Pocket.Green, fontSize = 13.sp)
            if (file.del > 0) Text("−${file.del}", Modifier.padding(start = 8.dp), color = colors.error, fontSize = 13.sp)
            Icon(
                painterResource(R.drawable.ic_chevron), null, Modifier.padding(start = 8.dp).size(18.dp).rotate(if (open) 180f else 0f),
                tint = colors.onSurfaceVariant,
            )
        }
        if (open) {
            when {
                file.hidden -> Hint("Hier könnten Passwörter oder Schlüssel drinstehen, deshalb bleibt der Inhalt auf deinem PC.")
                file.diff.isEmpty() -> Hint("Kein Text, den man zeigen könnte.")
                else -> CodeBlock(Part.Code("diff", file.diff), Modifier.padding(horizontal = 4.dp, vertical = 4.dp), back = Pocket.Back)
            }
        }
    }
}

@Composable
fun UnpairDialog(repo: Repo, onDone: () -> Unit) = AlertDialog(
    onDismissRequest = onDone, containerColor = Pocket.Card,
    title = { Text("Handy entkoppeln?") },
    text = { Text("Dann siehst du hier nichts mehr, bis du es neu koppelst. Deine Chats bleiben am PC.") },
    confirmButton = {
        TextButton(onClick = {
            onDone()
            repo.unpair()
        }) { Text("Entkoppeln", color = Pocket.Red) }
    },
    dismissButton = { TextButton(onClick = onDone) { Text("Abbrechen", color = Pocket.Text) } },
)

fun android.content.Context.openNotificationSettings() = startActivity(
    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName),
)
