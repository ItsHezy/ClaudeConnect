package me.hezy.connect

import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimeInput
import androidx.compose.material3.TimePickerDefaults
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.abs
import kotlinx.coroutines.launch

private enum class Pick { Model, Mode, Folder, From, To, Clear }

private val SIZES = listOf(0.9f to "Klein", 1f to "Normal", 1.15f to "Groß", 1.3f to "Riesig")
private val WAITS = listOf(0 to "Sofort", 1 to "1 Min.", 5 to "5 Min.", 15 to "15 Min.")

private fun clock(minutes: Int) = "%02d:%02d".format(minutes / 60, minutes % 60)

/** Everything the user can set for the app. Lies above the rest like a page of its own. */
@Composable
fun BoxScope.SettingsScreen(open: Boolean, repo: Repo, state: AppState, notificationsAllowed: Boolean, onUnpair: () -> Unit, onClose: () -> Unit) {
    BackHandler(open, onClose)
    AnimatedVisibility(open, Modifier.matchParentSize(), enter = slideInHorizontally { it }, exit = slideOutHorizontally { it }) {
        Column(Modifier.fillMaxSize().background(Pocket.Back).pointerInput(Unit) { detectTapGestures {} }.systemBarsPadding()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClose) { Icon(painterResource(R.drawable.ic_right), "Zurück", Modifier.size(22.dp).rotate(180f)) }
                Text("Einstellungen", Modifier.padding(start = 4.dp).semantics { heading() }, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            }
            Page(repo, state, notificationsAllowed, onUnpair)
        }
    }
}

@Composable
private fun Page(repo: Repo, state: AppState, notificationsAllowed: Boolean, onUnpair: () -> Unit) {
    val context = LocalContext.current
    val options = state.options
    var pick by rememberSaveable { mutableStateOf<Pick?>(null) }
    val prove = rememberProof()

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 10.dp).padding(bottom = 28.dp)) {
        Group("Verbindung") { Connection(repo, state) }

        Group("Benachrichtigungen") {
            if (!notificationsAllowed) Entry(R.drawable.ic_bell_off, "In Android ausgeschaltet", note = "Tippe, um sie einzuschalten", tint = Pocket.Red, color = Pocket.Red) { context.openNotificationSettings() }
            Toggle(R.drawable.ic_bell, "Antworten", options.answers, "Wenn Claude fertig ist oder dir schreibt", notificationsAllowed) { on -> repo.setOptions { it.copy(answers = on) } }
            Caption(R.drawable.ic_computer, "Was du am PC startest", "Meldung, wenn Claude dort fertig ist oder etwas wissen will")
            Choice(listOf("away" to "Wenn ich weg bin", "always" to "Immer", "never" to "Nie"), options.pcDone) { done ->
                val before = options.pcDone
                repo.setOptions { it.copy(pcDone = done) }
                repo.scope.launch { if (!repo.tellWhen(done)) repo.setOptions { it.copy(pcDone = before) } }
            }
            Spacer(Modifier.height(6.dp))
            Toggle(R.drawable.ic_hand, "Claude wartet auf dich", options.asks, "Bei Berechtigungen, Plänen und Fragen", notificationsAllowed) { on -> repo.setOptions { it.copy(asks = on) } }
            Toggle(R.drawable.ic_eye, "Inhalt zeigen", options.preview, "Sonst steht da nur, in welchem Chat etwas ist", notificationsAllowed) { on -> repo.setOptions { it.copy(preview = on) } }
            Toggle(R.drawable.ic_clock, "Ruhezeit", options.quiet, "Dann kommt alles ohne Ton und Vibration", notificationsAllowed) { on -> repo.setOptions { it.copy(quiet = on) } }
            if (options.quiet) Row(Modifier.padding(start = 44.dp, end = 12.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Pill(null, "Von ${clock(options.quietFrom)}", color = Pocket.Text, back = Pocket.Button) { pick = Pick.From }
                Pill(null, "bis ${clock(options.quietTo)}", color = Pocket.Text, back = Pocket.Button) { pick = Pick.To }
            }
            Entry(R.drawable.ic_settings, "Ton für Antworten", end = { Go() }) { context.openChannelSettings(Notifications.CHANNEL) }
            Entry(R.drawable.ic_settings, "Ton, wenn Claude wartet", end = { Go() }) { context.openChannelSettings(Notifications.ASK_CHANNEL) }
            if (notificationsAllowed) Entry(R.drawable.ic_send, "Test schicken") { Notifications.test(context) }
            state.chats.filter { it.id in options.muted }.forEach { chat ->
                Entry(R.drawable.ic_bell_off, chat.title, note = "Stumm. Tippe, um den Chat wieder einzuschalten") { repo.mute(chat.id, false) }
            }
        }

        val next = state.next
        Group("Neue Chats") {
            val model = state.about?.models?.find { it.id == next.model }?.name ?: modelName(next.model)
            Entry(effortIcon(next.effort) ?: R.drawable.ic_star, "Modell", note = listOf(model, effortName(next.effort)).filter { it.isNotEmpty() }.joinToString(" · "), end = { Go() }) { pick = Pick.Model }
            Entry(modeOf(next.mode).icon, "Berechtigungen", note = modeOf(next.mode).name, end = { Go() }) { pick = Pick.Mode }
            Entry(R.drawable.ic_folder, "Ordner", note = next.folder?.path ?: "Noch keiner gewählt", end = { Go() }) { pick = Pick.Folder }
        }

        Group("Ansicht") {
            Caption(R.drawable.ic_text, "Schriftgröße")
            Choice(SIZES, SIZES.minBy { abs(it.first - options.textSize) }.first) { size -> repo.setOptions { it.copy(textSize = size) } }
            Caption(R.drawable.ic_tool, "Was Claude im Chat tut", "Befehle, gelesene und geänderte Dateien")
            Choice(listOf(Tools.Text to "Nur Text", Tools.Short to "Kurz", Tools.All to "Alles"), options.tools) { tools -> repo.setOptions { it.copy(tools = tools) } }
            Toggle(R.drawable.ic_sun, "Bildschirm anlassen", options.stayAwake, "Solange Claude im offenen Chat arbeitet") { on -> repo.setOptions { it.copy(stayAwake = on) } }
        }

        Group("Schreiben") {
            Toggle(R.drawable.ic_auto, "Sofort dazwischen", options.interrupt, "Claude liest deine Nachricht schon während der Arbeit. Sonst danach.") { on -> repo.setOptions { it.copy(interrupt = on) } }
            Toggle(R.drawable.ic_enter, "Enter sendet", options.enterSends, "Statt eine neue Zeile anzufangen") { on -> repo.setOptions { it.copy(enterSends = on) } }
            LaunchedEffect(options.speech) { Voices.look(context, options.speech) }
            val pack = Voices.packs[options.speech]
            Caption(
                R.drawable.ic_mic, "Sprache beim Diktieren",
                when (pack) {
                    Pack.Ready -> "Sprachpaket ist geladen"
                    Pack.Loading -> "Sprachpaket wird geladen…"
                    else -> ""
                },
            )
            Choice(listOf("de-DE" to "Deutsch", "en-US" to "Englisch"), options.speech) { speech -> repo.setOptions { it.copy(speech = speech) } }
            if (pack == Pack.Missing) Entry(R.drawable.ic_down, "Sprachpaket laden", note = "Damit versteht dich die App besser") { Voices.load(context, options.speech) }
        }

        Group("Sicherheit") {
            val possible = Lock.possible(context)
            Toggle(
                R.drawable.ic_lock, "App sperren", options.lock && possible,
                if (possible) "Öffnet sich nur mit Fingerabdruck, Gesicht oder PIN" else "Dafür braucht dein Handy erst eine Bildschirmsperre", possible,
            ) { on ->
                prove(if (on) "App-Sperre einschalten" else "App-Sperre ausschalten") {
                    Lock.open()
                    repo.setOptions { it.copy(lock = on) }
                }
            }
            if (options.lock && possible) {
                Text("Sperren, wenn die App so lange zu war", Modifier.padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 8.dp), color = Pocket.Dim, fontSize = 13.sp)
                Choice(WAITS, options.lockAfter) { after -> repo.setOptions { it.copy(lockAfter = after) } }
                Spacer(Modifier.height(10.dp))
            }
        }

        Group("App") {
            Version(repo, state)
            val size by produceState<Long?>(null, pick) { value = repo.cacheSize() }
            Entry(R.drawable.ic_trash, "Bilder und Dateien löschen", note = size?.let { if (it < 100_000) "Gerade nichts gespeichert" else "${fileSize(it)} auf diesem Handy" }.orEmpty(), enabled = (size ?: 0) >= 100_000) { pick = Pick.Clear }
            Entry(R.drawable.ic_close, "Handy entkoppeln", tint = Pocket.Red, color = Pocket.Red, onClick = onUnpair)
        }
    }

    val next = state.next
    val close = { pick = null }
    when (pick) {
        Pick.Model -> ModelSheet(state.about, next.model, next.effort, false, { model -> repo.pick { it.copy(model = model) } }, { effort -> repo.pick { it.copy(effort = effort) } }, close)
        Pick.Mode -> ModeSheet(next.mode, state.about?.modes, false, { mode -> repo.pick { it.copy(mode = mode) } }, close)
        Pick.Folder -> FolderPicker(repo, state.about, next.folder, close) { folder ->
            repo.pick { it.copy(folder = folder) }
            pick = null
        }
        Pick.From -> TimeDialog("Ruhezeit beginnt", options.quietFrom, close) { at -> repo.setOptions { it.copy(quietFrom = at) } }
        Pick.To -> TimeDialog("Ruhezeit endet", options.quietTo, close) { at -> repo.setOptions { it.copy(quietTo = at) } }
        Pick.Clear -> AlertDialog(
            onDismissRequest = close, containerColor = Pocket.Card, title = { Text("Bilder und Dateien löschen?") },
            text = { Text("Dein Handy lädt sie neu, wenn du sie wieder ansiehst. Was älter als 30 Tage ist, liegt nur noch hier und wäre dann weg.") },
            confirmButton = {
                TextButton({
                    repo.scope.launch {
                        repo.clearCache()
                        pick = null
                    }
                }) { Text("Löschen", color = Pocket.Red) }
            },
            dismissButton = { TextButton(close) { Text("Abbrechen", color = Pocket.Text) } },
        )
        null -> {}
    }
}

@Composable
private fun Group(title: String, content: @Composable ColumnScope.() -> Unit) {
    Label(title)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Pocket.Side, RoundedCornerShape(16.dp)).padding(vertical = 4.dp), content = content)
}

@Composable
private fun Go() = Icon(painterResource(R.drawable.ic_right), null, Modifier.padding(start = 8.dp).size(16.dp), tint = Pocket.Dim)

@Composable
private fun Caption(icon: Int, text: String, note: String = "") = Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
    Icon(painterResource(icon), null, Modifier.padding(end = 12.dp).size(20.dp), tint = Pocket.Dim)
    Column {
        Text(text, fontSize = 15.sp, lineHeight = 20.sp)
        if (note.isNotEmpty()) Text(note, color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp)
    }
}

@Composable
private fun Detail(name: String, value: String, color: Color = Pocket.Text) = Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 5.dp)) {
    Text(name, Modifier.weight(1f), color = Pocket.Dim, fontSize = 14.sp)
    Text(value, color = color, fontSize = 14.sp)
}

/** Asks the PC how it is, and shows how fast the way there is. */
@Composable
private fun Connection(repo: Repo, state: AppState) {
    var tries by remember { mutableIntStateOf(0) }
    val got by load(tries) { repo.health() }
    val now = got
    val (color, text) = when {
        state.link == Link.Offline -> Pocket.Red to if (state.online) "Server nicht erreichbar" else "Kein Internet"
        now is Loaded.Got -> Pocket.Green to "Verbunden"
        now is Loaded.Failed -> Pocket.Red to "PC antwortet nicht"
        else -> Pocket.Dim to "Prüfe…"
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.ic_computer), null, Modifier.padding(end = 12.dp).size(20.dp), tint = Pocket.Dim)
        Text((now as? Loaded.Got)?.value?.first?.name?.ifEmpty { null } ?: "Dein PC", Modifier.weight(1f), fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(text, Modifier.padding(end = 8.dp), color = Pocket.Dim, fontSize = 13.sp)
        Box(Modifier.size(8.dp).background(color, CircleShape))
    }
    when (now) {
        is Loaded.Wait -> {}
        is Loaded.Failed -> Hint(now.why)
        is Loaded.Got -> {
            val (pc, server, far) = now.value
            if (repo.wire.joined) {
                Detail("Weg", if (repo.wire.way == Wire.Way.Direct) "Direkt zum PC" else "Über den Server")
                Detail("Verschlüsselung", "Ende zu Ende")
                Detail("Bis zum PC und zurück", "$server ms")
            } else {
                Detail("Zum Server", "$server ms")
                Detail("Bis zum PC und zurück", "$far ms")
                Detail("Sofort-Verbindung", if (pc.bell) "An" else "Aus, fragt alle paar Sekunden nach", if (pc.bell) Pocket.Text else Pocket.Amber)
            }
            Detail("Aussetzer am PC, letzte 24 h", if (pc.lost.isEmpty()) "Keine" else "${pc.lost.size}, zuletzt ${timeLabel(pc.lost.last())}")
            if (pc.claude.isNotEmpty()) Detail("Claude Code", pc.claude)
            Detail("Chats im Hintergrund offen", "${pc.open}")
            pc.cpu?.let { Detail("Prozessor durch Claude Connect", "%.2f %%".format(java.util.Locale.GERMANY, it)) }
            if (pc.memory > 0) Detail("Arbeitsspeicher frei", "${fileSize(pc.free)} von ${fileSize(pc.memory)}")
        }
    }
    Entry(R.drawable.ic_refresh, "Nochmal prüfen", enabled = now !is Loaded.Wait) { tries++ }
    val pc = (now as? Loaded.Got)?.value?.first
    if (repo.wire.joined && pc != null) {
        var more by rememberSaveable { mutableStateOf(false) }
        Entry(R.drawable.ic_lock, "Sicherheitsnummer und Zugang", end = { Go() }) { more = !more }
        if (more) {
            Text(repo.wire.number, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), fontFamily = FontFamily.Monospace, fontSize = 15.sp, lineHeight = 24.sp)
            Hint("Frag Claude am PC nach der Sicherheitsnummer. Ist es dieselbe, liest auf dem Weg niemand mit.")
            Hint(
                if (!repo.hasServer) "Dein Handy redet direkt mit dem PC, ohne Server dazwischen. Dafür müssen beide im selben Netz sein. Für unterwegs installierst du auf beiden die kostenlose App Tailscale."
                else if (pc.reachable) "Dein PC ist auch von unterwegs direkt erreichbar. Der Server im Netz hilft nur noch, wenn das einmal nicht geht."
                else "Zu Hause im WLAN geht alles direkt zum PC. Unterwegs reicht der Server im Netz verschlüsselte Pakete weiter, die er nicht lesen kann. Am Router musst du nichts einstellen.",
            )
        }
    }
    LaunchedEffect(pc?.done) { if (!pc?.done.isNullOrEmpty()) repo.setOptions { it.copy(pcDone = pc!!.done) } }
}

@Composable
private fun Version(repo: Repo, state: AppState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var said by remember { mutableStateOf("Tippe, um nach Updates zu suchen") }
    val update = state.update
    val progress by repo.updater.progress.collectAsStateWithLifecycle()
    Entry(R.drawable.ic_refresh, "Version ${BuildConfig.VERSION_NAME}", note = if (progress != null) "Wird geladen… ${(progress!! * 100).toInt()} %" else if (update != null) "Version $update ist da. Tippe, um sie zu installieren" else said) {
        if (update != null) return@Entry repo.updater.start(context)
        said = "Suche…"
        scope.launch { said = if (!repo.checkUpdate(now = true)) "Das ließ sich gerade nicht prüfen" else "Das ist die neueste" }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeDialog(title: String, minutes: Int, onClose: () -> Unit, onDone: (Int) -> Unit) {
    val time = rememberTimePickerState(minutes / 60, minutes % 60, is24Hour = true)
    AlertDialog(
        onDismissRequest = onClose, containerColor = Pocket.Card, title = { Text(title) },
        text = {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                TimeInput(
                    time,
                    colors = TimePickerDefaults.colors(
                        timeSelectorSelectedContainerColor = Pocket.Button, timeSelectorSelectedContentColor = Pocket.Text, timeSelectorUnselectedContainerColor = Pocket.Back,
                        timeSelectorUnselectedContentColor = Pocket.Text,
                    ),
                )
            }
        },
        confirmButton = {
            TextButton({
                onDone(time.hour * 60 + time.minute)
                onClose()
            }) { Text("Übernehmen", color = Pocket.AccentText) }
        },
        dismissButton = { TextButton(onClose) { Text("Abbrechen", color = Pocket.Text) } },
    )
}

private fun Context.openChannelSettings(channel: String) = startActivity(
    Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName).putExtra(Settings.EXTRA_CHANNEL_ID, channel),
)

fun Context.openPage(url: String) = startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
