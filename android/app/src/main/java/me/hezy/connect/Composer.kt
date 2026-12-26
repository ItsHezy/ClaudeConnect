package me.hezy.connect

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlin.math.roundToInt

private const val MOST = 10

/** What the line below the text field shows and does. */
class Controls(
    val mode: String, val model: String, val effort: String,
    /** How full the context window is, or null in a new chat. */
    val fill: Float?,
    val onMode: () -> Unit, val onModel: () -> Unit, val onContext: () -> Unit,
)

/**
 * The text field with everything around it. Without [controls] only for words, as in the side chat. [onAside]: "/btw" with a question, or
 * with nothing to open the side chat.
 */
@Composable
fun Composer(
    hint: String, controls: Controls?, canStop: Boolean, onStop: () -> Unit, commands: List<Command>?, onCommand: (Boolean) -> Unit,
    start: String = "", enabled: Boolean = true, enterSends: Boolean = false, speech: String = "de-DE",
    onSpeech: (String) -> Unit = {}, given: Shared? = null, onTaken: () -> Unit = {}, onAside: ((String) -> Unit)? = null, onSend: (String, List<Uri>) -> Unit,
) {
    var input by rememberSaveable(start, stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue(start, TextRange(start.length))) }
    val text = input.text
    // Typing "/" lists the commands of this chat, as in Claude Code.
    val command = text.takeIf { it.startsWith("/") && it.none(Char::isWhitespace) }?.drop(1)
    LaunchedEffect(command != null) { onCommand(command != null) }
    var picked by rememberSaveable { mutableStateOf(emptyList<Uri>()) }
    // From another app. What was typed before stays in front of it.
    LaunchedEffect(given) {
        if (given == null) return@LaunchedEffect
        val whole = listOf(input.text.trimEnd(), given.text).filter { it.isNotEmpty() }.joinToString("\n").take(8000)
        input = TextFieldValue(whole, TextRange(whole.length))
        picked = (picked + given.files).distinct().take(MOST)
        onTaken()
    }
    val ready = enabled && (text.isNotBlank() || picked.isNotEmpty())
    // As in Claude Code: with nothing typed, the button stops Claude.
    val stop = canStop && text.isBlank() && picked.isEmpty()
    // Dictation writes at the cursor, between what was there.
    val context = LocalContext.current
    var around by remember { mutableStateOf("" to "") }
    // Where the words are that may still change. They are drawn paler.
    var unsure by remember(start) { mutableStateOf(TextRange.Zero) }
    val pale = remember(unsure) {
        if (unsure.collapsed) VisualTransformation.None
        else VisualTransformation { shown ->
            val end = unsure.max.coerceAtMost(shown.length)
            TransformedText(AnnotatedString(shown.text, listOf(AnnotatedString.Range(SpanStyle(color = Pocket.Dim), unsure.min.coerceAtMost(end), end))), OffsetMapping.Identity)
        }
    }
    val dictation = remember(start) {
        Dictation(context, onWords = { settled, open ->
            val (before, after) = around
            // Not every recognition writes capitals.
            val begins = before.trimEnd().lastOrNull().let { it == null || it in ".!?" }
            fun String.begin() = if (begins) replaceFirstChar(Char::uppercase) else this
            val said = joinWords(before, settled.begin())
            val text = joinWords(said, if (settled.isEmpty()) open.begin() else open)
            input = TextFieldValue(joinWords(text, after).take(8000), TextRange(text.length.coerceAtMost(8000)))
            unsure = TextRange(said.length, text.length)
        }) { problem -> android.widget.Toast.makeText(context, problem, android.widget.Toast.LENGTH_LONG).show() }
    }
    fun dictate() {
        around = input.text.take(input.selection.min) to input.text.drop(input.selection.max)
        dictation.start(speech)
    }
    val microphone = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) dictate() else android.widget.Toast.makeText(context, "Erlaube der App das Mikrofon in den Android-Einstellungen", android.widget.Toast.LENGTH_LONG).show()
    }
    // Never listens while something else is in front.
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { dictation.covered() }
    DisposableEffect(dictation) { onDispose { dictation.end() } }
    // The answer can take a second, so it is asked for before the user taps the microphone.
    LaunchedEffect(speech) { Voices.look(context, speech) }
    val view = LocalView.current
    DisposableEffect(dictation.on) {
        if (dictation.on) view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }
    fun submit() {
        if (!ready) return
        dictation.end()
        val aside = if (onAside == null) null else asideIn(text)
        if (aside != null) {
            // Pictures wait here for the next text to the chat itself.
            onAside!!(aside)
            input = TextFieldValue()
            return
        }
        onSend(text, picked)
        input = TextFieldValue()
        picked = emptyList()
    }

    Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))) {
        if (command != null && controls != null) Commands(command, if (onAside == null) emptyList() else listOf(BTW), commands) {
            if (onAside != null && it == BTW.name) {
                input = TextFieldValue()
                onAside("")
            } else input = TextFieldValue("/$it ", TextRange(it.length + 2))
        }
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 10.dp).padding(top = 6.dp, bottom = 10.dp).clip(RoundedCornerShape(20.dp))
                .background(Pocket.Card, RoundedCornerShape(20.dp)).border(1.dp, Pocket.CardEdge, RoundedCornerShape(20.dp)),
        ) {
            if (picked.isNotEmpty()) {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 12.dp, top = 12.dp)) {
                    picked.forEach { uri -> Picked(uri) { picked = picked - uri } }
                }
            }
            BasicTextField(
                value = input,
                onValueChange = {
                    // Typing takes over from the voice.
                    if (it.text != input.text) dictation.end()
                    input = if (it.text.length <= 8000) it else TextFieldValue(it.text.take(8000), TextRange(8000))
                },
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp).onPreviewKeyEvent {
                    // A real keyboard. Shift still makes a new line.
                    val sends = enterSends && it.key == Key.Enter && !it.isShiftPressed
                    if (sends && it.type == KeyEventType.KeyDown) submit()
                    sends
                },
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = Pocket.Text, fontSize = 16.sp, lineHeight = 22.sp),
                cursorBrush = SolidColor(Pocket.Accent),
                maxLines = 8,
                visualTransformation = pale,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = if (enterSends) ImeAction.Send else ImeAction.Default),
                keyboardActions = KeyboardActions(onSend = { submit() }),
                decorationBox = { field ->
                    Box {
                        if (text.isEmpty()) Text(if (!dictation.on) hint else if (dictation.ready) "Ich höre zu…" else "Moment…", color = Pocket.Dim, fontSize = 16.sp, lineHeight = 22.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        field()
                    }
                },
            )
            Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 8.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (controls != null) {
                    AttachButton { picked = (picked + it).distinct().take(MOST) }
                    val mode = modeOf(controls.mode)
                    IconButton(controls.onMode, Modifier.size(40.dp)) {
                        Icon(painterResource(mode.icon), "Berechtigungsmodus: ${mode.name}", Modifier.size(20.dp), tint = if (controls.mode == "bypassPermissions") Pocket.Amber else Pocket.Dim)
                    }
                }
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                    if (dictation.on) {
                        val english = speech.startsWith("en")
                        Pill(R.drawable.ic_globe, if (english) "Englisch" else "Deutsch", color = Pocket.Text) {
                            val other = if (english) "de-DE" else "en-US"
                            onSpeech(other)
                            dictation.switch(other)
                        }
                    } else if (controls != null) ModelPill(controls.model, controls.effort, onClick = controls.onModel)
                }
                if (controls?.fill != null) Ring(controls.fill, controls.onContext)
                MicButton(dictation.on, { dictation.level }) {
                    if (dictation.on) dictation.stop()
                    else if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) dictate()
                    else microphone.launch(Manifest.permission.RECORD_AUDIO)
                }
                Spacer(Modifier.size(4.dp))
                Box(
                    Modifier.size(38.dp).clip(RoundedCornerShape(12.dp)).background(if (ready || stop) Pocket.Accent else Pocket.Button, RoundedCornerShape(12.dp))
                        .clickable(enabled = ready || stop, role = Role.Button) {
                            if (stop) onStop() else submit()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (stop) Icon(painterResource(R.drawable.ic_stop), "Claude stoppen", Modifier.size(18.dp), tint = Color.White)
                    else Icon(painterResource(R.drawable.ic_send), "Senden", Modifier.size(20.dp), tint = if (ready) Color.White else Pocket.Dim)
                }
            }
        }
    }
}

/** Starts and stops dictation. While it listens, a disc behind the microphone follows the voice. */
@Composable
private fun MicButton(on: Boolean, level: () -> Float, onClick: () -> Unit) {
    val loud by animateFloatAsState(if (on) level() else 0f, tween(120), label = "voice")
    Box(
        Modifier.size(40.dp).clip(CircleShape).clickable(onClickLabel = if (on) "Diktat beenden" else "Diktieren", role = Role.Button, onClick = onClick)
            .drawBehind { if (on) drawCircle(Pocket.Accent.copy(alpha = 0.35f + 0.4f * loud), size.minDimension * (0.36f + 0.14f * loud)) },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(R.drawable.ic_mic), if (on) "Diktat beenden" else "Diktieren", Modifier.size(20.dp), tint = if (on) Color.White else Pocket.Dim)
    }
}

/** How full the context window is. */
@Composable
private fun Ring(fill: Float, onClick: () -> Unit) = Box(
    Modifier.size(38.dp).clip(CircleShape).clickable(onClickLabel = "Kontextfenster zeigen", onClick = onClick)
        .semantics { contentDescription = "Kontextfenster zu ${(fill * 100).roundToInt()} Prozent voll" },
    contentAlignment = Alignment.Center,
) {
    Canvas(Modifier.size(18.dp)) {
        val line = Stroke(2.6.dp.toPx(), cap = StrokeCap.Round)
        drawCircle(Color(0xFF5A5A5A), style = Stroke(2.6.dp.toPx()))
        if (fill > 0) drawArc(if (fill > 0.8f) Pocket.Amber else Pocket.Text, -90f, 360 * fill.coerceAtLeast(0.02f), false, style = line)
    }
}

@Composable
private fun Commands(typed: String, own: List<Command>, all: List<Command>?, onPick: (String) -> Unit) {
    val colors = MaterialTheme.colorScheme
    val fits = remember(typed, own, all) {
        (own + all.orEmpty()).distinctBy { it.name }.filter { it.name.contains(typed, ignoreCase = true) }.sortedByDescending { it.name.startsWith(typed, ignoreCase = true) }
    }
    if (fits.isEmpty()) {
        if (all == null) {
            Text("Lade Befehle vom PC…", Modifier.padding(start = 20.dp, top = 10.dp), color = colors.onSurfaceVariant, fontSize = 13.sp)
        }
        return
    }
    LazyColumn(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp).heightIn(max = 216.dp)
            .clip(RoundedCornerShape(16.dp)).background(colors.surfaceContainer, RoundedCornerShape(16.dp)),
    ) {
        items(fits, key = { it.name }) { c ->
            Column(Modifier.fillMaxWidth().clickable { onPick(c.name) }.heightIn(min = 48.dp).padding(horizontal = 16.dp, vertical = 7.dp), Arrangement.Center) {
                Text("/${c.name}", fontSize = 15.sp, lineHeight = 19.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (c.text.isNotEmpty()) {
                    Text(c.text, color = colors.onSurfaceVariant, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (all == null) item { Text("Lade die anderen vom PC…", Modifier.padding(start = 16.dp, top = 4.dp, bottom = 12.dp), color = colors.onSurfaceVariant, fontSize = 12.sp) }
    }
}

@Composable
private fun AttachButton(onPicked: (List<Uri>) -> Unit) {
    val files = LocalContext.current.repo.files
    var menu by remember { mutableStateOf(false) }
    // Survives the camera app pushing this one out of memory.
    var photo by rememberSaveable { mutableStateOf<Uri?>(null) }
    val pictures = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MOST), onPicked)
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), onPicked)
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        if (taken) photo?.let { onPicked(listOf(it)) }
    }
    val context = LocalContext.current
    Box {
        IconButton({ menu = true }, Modifier.size(40.dp)) {
            Icon(painterResource(R.drawable.ic_plus), "Anhängen", tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        DropdownMenu(menu, { menu = false }, shape = RoundedCornerShape(16.dp)) {
            @Composable
            fun item(label: String, action: () -> Unit) = DropdownMenuItem(text = { Text(label) }, onClick = {
                menu = false
                runCatching(action).onFailure {
                    android.widget.Toast.makeText(context, "Dafür gibt es auf deinem Handy keine App", android.widget.Toast.LENGTH_SHORT).show()
                }
            })
            item("Foto aufnehmen") { files.cameraUri().let { photo = it; camera.launch(it) } }
            item("Bilder") { pictures.launch(PickVisualMediaRequest(ImageOnly)) }
            item("Datei") { documents.launch(arrayOf("*/*")) }
        }
    }
}

@Composable
private fun Picked(uri: Uri, onRemove: () -> Unit) {
    val files = LocalContext.current.repo.files
    val image by produceState<ImageBitmap?>(null, uri) { value = files.preview(uri) }
    val name = remember(uri) { files.nameOf(uri) }
    val colors = MaterialTheme.colorScheme
    Box(Modifier.padding(end = 8.dp).size(76.dp).clip(RoundedCornerShape(14.dp)).background(colors.surfaceContainer, RoundedCornerShape(14.dp))) {
        val now = image
        if (now != null) {
            Image(now, name, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        } else {
            Text(
                name, Modifier.align(Alignment.BottomStart).padding(8.dp), color = colors.onSurface, fontSize = 11.sp, lineHeight = 14.sp,
                maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
        IconButton(onRemove, Modifier.align(Alignment.TopEnd).size(36.dp)) {
            Box(Modifier.size(22.dp).background(colors.background.copy(alpha = 0.85f), CircleShape), contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.ic_close), "$name entfernen", Modifier.size(14.dp), tint = colors.onBackground)
            }
        }
    }
}
