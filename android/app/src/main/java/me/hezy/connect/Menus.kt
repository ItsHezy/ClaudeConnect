package me.hezy.connect

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.IOException

// The menus of the PC app, as sheets from the bottom.

class Mode(val id: String, val name: String, val short: String, val text: String, val icon: Int)

private val MODES = listOf(
    Mode("default", "Manuell", "Manuell", "Fragt, bevor Claude etwas ändert oder ausführt", R.drawable.ic_hand),
    Mode("acceptEdits", "Bearbeitungen akzeptieren", "Bearbeiten", "Ändert Dateien ohne Nachfrage, fragt bei Befehlen", R.drawable.ic_edit),
    Mode("plan", "Planmodus", "Plan", "Liest und plant nur, bis du den Plan annimmst", R.drawable.ic_plan),
    Mode("auto", "Auto-Modus", "Auto", "Claude entscheidet selbst, wann es dich fragt", R.drawable.ic_auto),
    Mode("bypassPermissions", "Berechtigungen umgehen", "Umgehen", "Macht alles ohne Nachfrage", R.drawable.ic_bypass),
)

fun modeOf(id: String) = MODES.find { it.id == id } ?: MODES[0]

private val EFFORTS = listOf("low" to "Niedrig", "medium" to "Mittel", "high" to "Hoch", "xhigh" to "Extra hoch", "max" to "Max")

fun effortName(id: String) = EFFORTS.find { it.first == id }?.second.orEmpty()

/** Bars that fill up with the effort, and a spark on top of the last one. */
fun effortIcon(id: String): Int? = when (id) {
    "low" -> R.drawable.ic_effort_low
    "medium" -> R.drawable.ic_effort_medium
    "high" -> R.drawable.ic_effort_high
    "xhigh" -> R.drawable.ic_effort_xhigh
    "max" -> R.drawable.ic_effort_max
    else -> null
}

/** The model with the sign of its effort in front. [full]: also the name of the effort. */
@Composable
fun ModelPill(model: String, effort: String, full: Boolean = false, color: Color = Pocket.Dim, back: Color = Color.Transparent, onClick: () -> Unit) {
    val level = effortName(effort)
    Pill(
        effortIcon(effort), if (full && level.isNotEmpty()) "$model · $level" else model, color = color, back = back, says = if (full || level.isEmpty()) null else "Aufwand: $level",
        tint = if (effort == "max") Pocket.AccentText else color, onClick = onClick,
    )
}

private const val ON_PC_NOW = "Der Chat ist gerade auch am PC offen. Was du hier wählst, gilt ab deiner nächsten Nachricht vom Handy."

@Composable
private fun Check(on: Boolean) {
    if (on) Icon(painterResource(R.drawable.ic_check), "Ausgewählt", Modifier.padding(start = 12.dp).size(18.dp), tint = Pocket.Text)
}

@Composable
fun ModeSheet(now: String, allowed: List<String>?, onPc: Boolean, onPick: (String) -> Unit, onClose: () -> Unit) = Sheet("Berechtigungsmodus", onClose) {
    var sure by remember { mutableStateOf(false) }
    if (onPc) Hint(ON_PC_NOW)
    if (sure) {
        Hint("Claude führt dann Befehle aus und ändert oder löscht Dateien auf deinem PC, ohne dich zu fragen. Stell es nur für Ordner ein, bei denen das okay ist.")
        Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TextButton({ sure = false }, Modifier.weight(1f).height(48.dp)) { Text("Abbrechen", color = Pocket.Text) }
            Button(
                {
                    onPick("bypassPermissions")
                    onClose()
                },
                Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(12.dp), colors = ButtonDefaults.buttonColors(containerColor = Pocket.Amber, contentColor = Color(0xFF241804)),
            ) { Text("Umgehen", fontWeight = FontWeight.SemiBold) }
        }
        return@Sheet
    }
    for (mode in MODES) {
        if (allowed != null && mode.id !in allowed && mode.id != now) continue
        val bypass = mode.id == "bypassPermissions"
        Entry(mode.icon, mode.name, note = mode.text, tint = if (bypass) Pocket.Amber else Pocket.Dim, color = if (bypass) Pocket.Amber else Pocket.Text, end = { Check(mode.id == now) }) {
            if (bypass && now != mode.id) sure = true
            else {
                if (mode.id != now) onPick(mode.id)
                onClose()
            }
        }
    }
}

private val ABOUT_MODELS = mapOf(
    "For complex work and everyday tasks" to "Für schwierige Arbeit und den Alltag", "For your toughest challenges" to "Für deine härtesten Aufgaben",
    "Most efficient for simpler tasks" to "Am sparsamsten bei einfacheren Aufgaben", "Fastest for quick answers" to "Am schnellsten für kurze Antworten",
)

@Composable
fun ModelSheet(about: About?, model: String, effort: String, onPc: Boolean, onModel: (String) -> Unit, onEffort: (String) -> Unit, onClose: () -> Unit) =
    Sheet("Modell", onClose) {
        if (onPc) Hint(ON_PC_NOW)
        val models = about?.models.orEmpty()
        val bare = model.substringBefore('[')
        if (model.isNotEmpty() && models.none { it.id == bare }) Entry(null, modelName(model), note = "In diesem Chat eingestellt", end = { Check(true) }) {}
        for (m in models) {
            Entry(null, m.name, note = ABOUT_MODELS[m.text] ?: m.text, end = { Check(m.id == bare) }) { if (m.id != bare) onModel(m.id) }
        }
        if (about == null) Hint("Die Modelle kommen von deinem PC. Er antwortet gerade nicht.")
        val efforts = models.find { it.id == bare }?.efforts ?: EFFORTS.map { it.first }
        if (efforts.isEmpty()) return@Sheet
        Label("Aufwand")
        Choice(EFFORTS.filter { it.first in efforts }, effort, icon = ::effortIcon, onPick = onEffort)
        Hint("Mehr Aufwand denkt gründlicher nach, braucht länger und verbraucht mehr von deinem Limit.")
    }

/** Something the PC has to look up first. */
sealed interface Loaded<out T> {
    data object Wait : Loaded<Nothing>
    data class Got<T>(val value: T) : Loaded<T>
    data class Failed(val why: String) : Loaded<Nothing>
}

@Composable
fun <T> load(key: Any?, get: suspend () -> T) = produceState<Loaded<T>>(Loaded.Wait, key) {
    value = Loaded.Wait
    value = try {
        Loaded.Got(get())
    } catch (e: IOException) {
        Loaded.Failed(if (e is Repo.Refused || e is PcAway) e.message!! else "Dein PC ist gerade nicht erreichbar.")
    }
}

@Composable
fun Loading(text: String) = Row(Modifier.padding(horizontal = 12.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically) {
    Burst(18.dp)
    Text(text, Modifier.padding(start = 12.dp), color = Pocket.Dim, fontSize = 14.sp)
}

@Composable
fun Bar(part: Float, color: Color, modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(7.dp).clip(CircleShape).background(Pocket.Button, CircleShape)) {
    if (part > 0) Box(Modifier.fillMaxWidth(part.coerceIn(0.015f, 1f)).height(7.dp).background(color, CircleShape))
}

private val PARTS = mapOf(
    "system_prompt" to "Systemprompt", "system_tools" to "System-Werkzeuge", "mcp_tools" to "MCP-Werkzeuge", "custom_agents" to "Agenten",
    "memory_files" to "Gedächtnis und Anweisungen", "skills" to "Skills", "messages" to "Nachrichten",
)

@Composable
fun ContextSheet(repo: Repo, chat: Chat, onCompact: () -> Unit, onClose: () -> Unit) = Sheet("Kontextfenster", onClose) {
    val info = chat.info
    val got by load(chat.id to info?.used) { repo.filling(chat.id) }
    val full = (got as? Loaded.Got)?.value
    val used = full?.used ?: info?.used ?: 0
    val max = full?.max ?: info?.max ?: 0
    if (max > 0) {
        val part = used.toFloat() / max
        Bar(part, if (part > 0.8f) Pocket.Amber else Pocket.Text, Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
        Text("${tokens(used)} von ${tokens(max)} Tokens · ${"%.0f".format(part * 100)} %", Modifier.padding(horizontal = 12.dp), fontSize = 14.5.sp)
    }
    when (val g = got) {
        is Loaded.Wait -> Loading("Dein PC zählt nach…")
        is Loaded.Failed -> Hint(g.why)
        is Loaded.Got -> Column(Modifier.padding(top = 12.dp)) {
            g.value.parts.sortedByDescending { it.third }.forEach { (id, name, count) ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
                    Text(PARTS[id] ?: name, Modifier.weight(1f), color = Pocket.Dim, fontSize = 14.sp)
                    Text(tokens(count), fontSize = 14.sp)
                }
            }
        }
    }
    if (info?.here == true && used > 0) {
        Button(
            {
                onCompact()
                onClose()
            },
            Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(top = 12.dp).height(48.dp), shape = RoundedCornerShape(12.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Pocket.Button, contentColor = Pocket.Text),
        ) { Text("Unterhaltung verdichten") }
    }
    Hint("Wird das Fenster voll, fasst Claude Code Älteres von selbst zusammen.")
}

@Composable
fun UsageSheet(repo: Repo, onClose: () -> Unit) = Sheet("Nutzung", onClose) {
    var tries by remember { mutableIntStateOf(0) }
    val got by load(tries) { repo.usage() }
    when (val g = got) {
        is Loaded.Wait -> Loading("Dein PC schaut nach…")
        is Loaded.Failed -> {
            Hint(g.why)
            TextButton({ tries++ }) { Text("Nochmal versuchen", color = Pocket.AccentText) }
        }
        is Loaded.Got -> {
            if (g.value.limits.isEmpty()) Hint("Für dieses Konto meldet Claude keine Limits.")
            val now = remember(g) { System.currentTimeMillis() }
            g.value.limits.forEach { limit ->
                Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp)) {
                    Row {
                        Text(
                            when (limit.kind) {
                                "session" -> "5-Stunden-Limit"
                                "weekly_all" -> "Woche, alle Modelle"
                                else -> listOf("Woche", limit.model).filter { it.isNotEmpty() }.joinToString(", nur ")
                            },
                            Modifier.weight(1f), fontSize = 15.sp,
                        )
                        Text("${limit.percent} %", fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    }
                    Bar(limit.percent / 100f, if (limit.percent >= 90) Pocket.Red else if (limit.percent >= 75) Pocket.Amber else Pocket.Blue, Modifier.padding(vertical = 8.dp))
                    if (limit.resetsAt > now) Text("Neu in ${span(limit.resetsAt - now)}", color = Pocket.Dim, fontSize = 13.sp)
                }
            }
            if (g.value.plan.isNotEmpty()) Hint("Tarif: ${g.value.plan.replaceFirstChar(Char::uppercase)}")
        }
    }
}
