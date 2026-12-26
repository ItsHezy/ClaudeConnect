package me.hezy.connect

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.io.IOException
import kotlinx.coroutines.launch

/** What a new chat starts with: the last picks, or what the PC uses. */
val AppState.next: Picks
    get() {
        val model = picks.model.takeIf { id -> about == null || about.models.any { it.id == id } }.orEmpty()
        return Picks(
            folder = picks.folder ?: about?.recents?.firstOrNull(),
            model = model.ifEmpty { about?.models?.let { all -> all.find { it.id == about.model } ?: all.firstOrNull() }?.id.orEmpty() },
            effort = picks.effort.ifEmpty { about?.effort.orEmpty() }.ifEmpty { "high" },
            mode = picks.mode.ifEmpty { about?.mode.orEmpty() }.ifEmpty { "default" },
        )
    }

/** The start of a new chat: folder, settings and the first text. */
@Composable
fun NewChat(repo: Repo, state: AppState, onMode: () -> Unit, onModel: () -> Unit) {
    val next = state.next
    var folders by rememberSaveable { mutableStateOf(false) }
    // The first text while the user is asked about a folder.
    var asked by remember { mutableStateOf<Pair<String, List<Uri>>?>(null) }
    fun begin(folder: Place, text: String, picked: List<Uri>) {
        repo.pick { it.copy(folder = folder) }
        repo.scope.launch { repo.start(folder, next.model, next.effort, next.mode, text, picked) }
    }

    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).fillMaxWidth().padding(24.dp), androidx.compose.foundation.layout.Arrangement.Center, Alignment.CenterHorizontally) {
            Icon(painterResource(R.drawable.ic_clawd), null, Modifier.size(width = 84.dp, height = 54.dp), tint = Color.Unspecified)
            Text("Was steht an?", Modifier.padding(top = 18.dp), fontFamily = ClaudeFont, fontSize = 25.sp, lineHeight = 31.sp, textAlign = TextAlign.Center)
            if (state.about == null) Hint("Sobald dein PC an ist, kannst du hier einen neuen Chat starten.", Modifier.padding(top = 4.dp))
        }
        Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(R.drawable.ic_computer), null, Modifier.padding(start = 9.dp, end = 6.dp).size(17.dp), tint = Pocket.Dim)
            Text("Lokal", color = Pocket.Dim, fontSize = 13.5.sp)
            Pill(R.drawable.ic_folder, next.folder?.name ?: "Ordner wählen", Modifier.padding(start = 4.dp), color = Pocket.Text) { folders = true }
        }
        Composer(
            hint = "Beschreib eine Aufgabe oder stell eine Frage",
            controls = Controls(next.mode, state.about?.models?.find { it.id == next.model }?.name ?: "Modell", next.effort, null, onMode, onModel) {},
            canStop = false, onStop = {}, commands = emptyList(), onCommand = {}, start = state.returned.orEmpty(), enabled = next.model.isNotEmpty(), enterSends = state.options.enterSends, speech = state.options.speech,
            onSpeech = { speech -> repo.setOptions { it.copy(speech = speech) } }, given = state.draft, onTaken = repo::draftTaken,
        ) { text, picked ->
            val folder = next.folder
            when {
                folder == null -> {
                    asked = text to picked
                    folders = true
                }
                !folder.trusted -> asked = text to picked
                else -> begin(folder, text, picked)
            }
        }
    }

    if (folders) {
        FolderPicker(repo, state.about, next.folder, onClose = {
            folders = false
            if (next.folder == null) asked = null
        }) { folder ->
            folders = false
            repo.pick { it.copy(folder = folder) }
            // The text was sent already, only its folder was missing.
            asked?.takeIf { folder.trusted }?.let { (text, picked) ->
                asked = null
                begin(folder, text, picked)
            }
        }
    }
    val folder = next.folder
    val waiting = asked
    if (waiting != null && folder != null && !folder.trusted && !folders) {
        AlertDialog(
            onDismissRequest = { asked = null }, containerColor = Pocket.Card,
            title = { Text("Diesem Ordner vertrauen?") },
            text = { Text("${folder.path}\n\nDort hast du am PC noch nicht mit Claude gearbeitet. Liegen im Ordner eigene Regeln oder Befehle für Claude, laufen sie mit. Mach nur weiter, wenn du weißt, woher die Dateien kommen.") },
            confirmButton = {
                TextButton({
                    asked = null
                    begin(folder.copy(trusted = true), waiting.first, waiting.second)
                }) { Text("Vertrauen und starten", color = Pocket.AccentText) }
            },
            dismissButton = { TextButton({ asked = null }) { Text("Abbrechen", color = Pocket.Text) } },
        )
    }
}

/** Walks through the folders of the PC. */
@Composable
fun FolderPicker(repo: Repo, about: About?, start: Place?, onClose: () -> Unit, onPick: (Place) -> Unit) {
    val scope = rememberCoroutineScope()
    var path by rememberSaveable { mutableStateOf("") } // Empty shows recent folders and drives.
    var here by remember { mutableStateOf<Listing?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var naming by rememberSaveable { mutableStateOf<String?>(null) } // Where a new folder goes.
    val homes = remember(about) { about?.homes.orEmpty() }
    LaunchedEffect(path) {
        here = null
        problem = null
        if (path.isEmpty()) return@LaunchedEffect
        try {
            here = repo.folders(path)
        } catch (e: IOException) {
            problem = if (e is Repo.Refused || e is PcAway) e.message else "Dein PC ist gerade nicht erreichbar."
        }
    }
    fun up() {
        path = here?.parent.orEmpty()
    }

    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        BackHandler(path.isNotEmpty(), ::up)
        Column(Modifier.fillMaxSize().background(Pocket.Back).safeDrawingPadding()) {
            Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton({ if (path.isEmpty()) onClose() else up() }) {
                    Icon(painterResource(if (path.isEmpty()) R.drawable.ic_close else R.drawable.ic_up), if (path.isEmpty()) "Schließen" else "Eine Ebene höher", Modifier.size(20.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(if (path.isEmpty()) "Ordner wählen" else here?.at?.name ?: "…", Modifier.semantics { heading() }, fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (path.isNotEmpty()) Text(path, color = Pocket.Dim, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.StartEllipsis)
                }
            }
            HorizontalDivider(color = Pocket.Line)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val now = here
                when {
                    path.isEmpty() -> LazyColumn(Modifier.fillMaxSize().padding(horizontal = 8.dp)) {
                        items(homes.take(2), key = { "new:$it" }) { home ->
                            Entry(R.drawable.ic_folder_plus, "Neuer Ordner in „${home.leaf}“", note = home) { naming = home }
                        }
                        if (!about?.recents.isNullOrEmpty()) item { Label("Zuletzt benutzt") }
                        items(about?.recents.orEmpty(), key = { it.path }) { place ->
                            Entry(R.drawable.ic_folder, place.name, note = place.path, end = { if (place.path == start?.path) Icon(painterResource(R.drawable.ic_check), "Ausgewählt", Modifier.size(18.dp)) }) { onPick(place) }
                        }
                        item { Label("Dieser PC") }
                        items(homes.filter { it != about?.home }, key = { "in:$it" }) { home -> Entry(R.drawable.ic_folder, home.leaf, note = home) { path = home } }
                        about?.home?.takeIf { it.isNotEmpty() }?.let { home -> item { Entry(R.drawable.ic_computer, "Persönlicher Ordner", note = home) { path = home } } }
                        items(about?.drives.orEmpty(), key = { it }) { drive -> Entry(R.drawable.ic_folder, drive) { path = drive } }
                    }
                    problem != null -> Hint(problem!!, Modifier.padding(16.dp))
                    now == null -> Burst(24.dp, Modifier.align(Alignment.Center))
                    else -> LazyColumn(Modifier.fillMaxSize().padding(horizontal = 8.dp)) {
                        item(key = ":new") { Entry(R.drawable.ic_folder_plus, "Neuer Ordner", note = "Wird in „${now.at.name}“ angelegt") { naming = now.at.path } }
                        items(now.folders, key = { it }) { name -> Entry(R.drawable.ic_folder, name) { path = now.at.path.trimEnd('\\', '/') + (if ('\\' in now.at.path) "\\" else "/") + name } }
                        if (now.folders.isEmpty()) item { Hint("Hier sind keine weiteren Ordner.") }
                        if (now.more > 0) item { Hint("${now.more} weitere passen hier nicht hin.") }
                    }
                }
            }
            here?.let { now ->
                Button({ onPick(now.at) }, Modifier.fillMaxWidth().padding(16.dp).heightIn(min = 50.dp), shape = RoundedCornerShape(14.dp)) {
                    Text("In „${now.at.name}“ arbeiten", fontSize = 15.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        naming?.let { parent -> NewFolder(repo, parent, { naming = null }, onPick) }
    }
}

/** Folders in which the user keeps their projects, the one with most of them first. A new project most likely goes there too. */
private val About.homes: List<String>
    get() = recents.map { it.path.trimEnd('\\', '/').replace(Regex("[\\\\/][^\\\\/]*$"), "") }
        // Not a whole drive, not the folder with everyone's personal folders, and nothing a program keeps for itself.
        .filter { it.contains(Regex("[\\\\/].")) && !home.startsWith("$it\\", ignoreCase = true) && !home.startsWith("$it/") && !it.contains(Regex("[\\\\/]\\.")) }
        .groupingBy { it }.eachCount().entries.sortedByDescending { it.value }.map { it.key }.take(3)
private val String.leaf get() = substringAfterLast('\\').substringAfterLast('/')

/** Makes a folder on the PC and picks it. Stays open with the reason when that did not work. */
@Composable
private fun NewFolder(repo: Repo, parent: String, onClose: () -> Unit, onPick: (Place) -> Unit) {
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    var making by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun make() {
        if (name.isBlank() || making) return
        making = true
        problem = null
        scope.launch {
            try {
                onPick(repo.makeFolder(parent, name.trim()))
            } catch (e: IOException) {
                problem = repo.reason(e)
            } finally {
                making = false
            }
        }
    }
    AlertDialog(
        onDismissRequest = onClose, modifier = Modifier.imePadding(), properties = DialogProperties(decorFitsSystemWindows = false), containerColor = Pocket.Card, title = { Text("Neuer Ordner") },
        text = {
            Column {
                Text("In $parent", color = Pocket.Dim, fontSize = 13.5.sp, lineHeight = 18.sp)
                OutlinedTextField(
                    name, {
                        name = it.take(80)
                        problem = null
                    },
                    Modifier.padding(top = 12.dp).fillMaxWidth().focusRequester(focus), placeholder = { Text("Name", color = Pocket.Dim) }, singleLine = true, isError = problem != null,
                    supportingText = problem?.let { { Text(it) } }, shape = RoundedCornerShape(12.dp),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done), keyboardActions = KeyboardActions { make() },
                )
            }
        },
        confirmButton = {
            val ready = name.isNotBlank() && !making
            TextButton(::make, enabled = ready) { Text(if (making) "Lege an…" else "Anlegen", color = if (ready) Pocket.AccentText else Pocket.Dim) }
        },
        dismissButton = { TextButton(onClose) { Text("Abbrechen", color = Pocket.Text) } },
    )
}

@Composable
fun NameDialog(title: String, before: String, action: String, onClose: () -> Unit, onDone: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf(before) }
    AlertDialog(
        onDismissRequest = onClose, containerColor = Pocket.Card, title = { Text(title) },
        text = { OutlinedTextField(name, { name = it.take(80) }, singleLine = true, shape = RoundedCornerShape(12.dp)) },
        confirmButton = { TextButton({ onDone(name.trim()) }, enabled = name.isNotBlank()) { Text(action, color = if (name.isNotBlank()) Pocket.AccentText else Pocket.Dim) } },
        dismissButton = { TextButton(onClose) { Text("Abbrechen", color = Pocket.Text) } },
    )
}
