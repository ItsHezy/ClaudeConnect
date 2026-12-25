package me.hezy.connect

import android.icu.text.BreakIterator
import android.view.HapticFeedbackConstants
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.animateDecay
import androidx.compose.animation.core.exponentialDecay
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEventTimeoutCancellationException
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** The browser that is open in the Claude app on the PC. The same page, live, and it can be used from here. With [low], there is little room. */
@Composable
fun BrowserPane(repo: Repo, low: Boolean, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val browser = repo.browser
    val page by browser.page.collectAsStateWithLifecycle()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val focus = LocalFocusManager.current
    val screen = LocalView.current
    LaunchedEffect(Unit) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { browser.show(1280) } }
    DisposableEffect(Unit) {
        val before = screen.keepScreenOn
        screen.keepScreenOn = true
        onDispose { screen.keepScreenOn = before }
    }

    // Whether the keyboard of the phone writes on the PC.
    var typing by remember { mutableStateOf(false) }
    val lens = remember { Lens() }
    // Only taps open and close the keyboard, not what Claude or somebody at the PC does.
    var asked by remember { mutableIntStateOf(-1) }
    LaunchedEffect(page.answer) {
        if (asked < 0 || page.answer <= asked) return@LaunchedEffect
        asked = -1
        if (page.writes) typing = true
        else if (typing) {
            typing = false
            focus.clearFocus()
        }
    }

    Column(modifier) {
        if (page.tabs.isNotEmpty() && !low) Tabs(page.tabs, browser)
        Address(page, browser, if (low) onClose else null)
        Box(Modifier.weight(1f).fillMaxWidth().background(Pocket.Back)) {
            val picture = page.picture
            if (picture != null) {
                Page(browser, page, lens) { asked = page.answer }
                if (!typing) IconButton(
                    { typing = true }, Modifier.align(Alignment.BottomEnd).padding(12.dp).clip(RoundedCornerShape(14.dp)).background(Pocket.Card.copy(alpha = 0.92f), RoundedCornerShape(14.dp)),
                ) { Icon(painterResource(R.drawable.ic_keyboard), "Tastatur", Modifier.size(22.dp), tint = Pocket.Text) }
            } else Message(page, browser)
        }
        if (typing && page.picture != null) Keys(browser, page.secret, lens.taps) {
            typing = false
            focus.clearFocus()
        }
    }
    page.question?.let { Question(it, browser) }
}

@Composable
private fun Tabs(tabs: List<PcTab>, browser: PcBrowser) {
    val list = rememberLazyListState()
    val on = tabs.indexOfFirst { it.on }
    LaunchedEffect(on, tabs.size) { if (on >= 0) list.animateScrollToItem(on) }
    Row(Modifier.fillMaxWidth().height(44.dp).padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        LazyRow(Modifier.weight(1f), list, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            itemsIndexed(tabs) { i, tab ->
                Row(
                    Modifier.clip(RoundedCornerShape(10.dp)).background(if (tab.on) Pocket.Button else Color.Transparent, RoundedCornerShape(10.dp))
                        .clickable(enabled = !tab.on, role = Role.Tab) { browser.steer("tab", i) }.height(38.dp).padding(start = 10.dp, end = if (tab.on) 2.dp else 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(painterResource(R.drawable.ic_globe), null, Modifier.size(15.dp), tint = Pocket.Dim)
                    Text(
                        tab.name, Modifier.padding(start = 7.dp).widthIn(max = 130.dp), color = if (tab.on) Pocket.Text else Pocket.Dim, fontSize = 13.sp, maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (tab.on) IconButton({ browser.steer("close", i) }, Modifier.size(34.dp)) { Icon(painterResource(R.drawable.ic_close), "Tab schließen", Modifier.size(14.dp), tint = Pocket.Dim) }
                }
            }
        }
        IconButton({ browser.steer("new") }, Modifier.size(44.dp)) { Icon(painterResource(R.drawable.ic_plus), "Neuer Tab", Modifier.size(19.dp), tint = Pocket.Dim) }
    }
}

@Composable
private fun Address(page: PcPage, browser: PcBrowser, onClose: (() -> Unit)?) {
    val focus = LocalFocusManager.current
    var draft by remember { mutableStateOf<TextFieldValue?>(null) }
    val around = if (onClose == null) PaddingValues(start = 4.dp, end = 10.dp, bottom = 8.dp) else PaddingValues(4.dp)
    Row(Modifier.fillMaxWidth().padding(around), verticalAlignment = Alignment.CenterVertically) {
        @Composable
        fun Tool(icon: Int, name: String, on: Boolean, what: String) = IconButton({ browser.steer(what) }, Modifier.size(44.dp), enabled = on) {
            Icon(painterResource(icon), name, Modifier.size(20.dp).alpha(if (on) 1f else 0.35f), tint = Pocket.Text)
        }
        if (draft == null) {
            Tool(R.drawable.ic_back, "Zurück", page.back, "back")
            if (page.forward) IconButton({ browser.steer("forward") }, Modifier.size(44.dp)) { Icon(painterResource(R.drawable.ic_right), "Vorwärts", Modifier.size(20.dp), tint = Pocket.Text) }
            Tool(R.drawable.ic_refresh, "Neu laden", page.picture != null, "reload")
        }
        val shape = RoundedCornerShape(12.dp)
        val style = TextStyle(color = Pocket.Text, fontSize = 14.5.sp)
        Box(Modifier.weight(1f).padding(start = 4.dp).clip(shape).background(Pocket.Card, shape).heightIn(min = 42.dp), contentAlignment = Alignment.CenterStart) {
            val now = draft
            if (now == null) Text(
                shortAddress(page.url).ifEmpty { "Adresse oder Suche" },
                Modifier.fillMaxWidth().clickable(enabled = page.state == "ok" || page.state == "blank", onClickLabel = "Adresse ändern") { draft = TextFieldValue(page.url, TextRange(0, page.url.length)) }
                    .padding(horizontal = 14.dp, vertical = 11.dp),
                color = if (page.url.isEmpty()) Pocket.Dim else Pocket.Text, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            ) else {
                val here = remember { FocusRequester() }
                var had by remember { mutableStateOf(false) }
                LaunchedEffect(Unit) { here.requestFocus() }
                BasicTextField(
                    now, { draft = it },
                    Modifier.fillMaxWidth().focusRequester(here).onFocusChanged {
                        if (it.isFocused) had = true else if (had) draft = null
                    }.padding(horizontal = 14.dp, vertical = 11.dp),
                    textStyle = style, singleLine = true, cursorBrush = SolidColor(Pocket.Accent),
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = {
                        if (now.text.isNotBlank()) browser.steer("go", url = now.text.trim())
                        focus.clearFocus()
                    }),
                )
            }
        }
        if (draft != null) TextButton({ focus.clearFocus() }) { Text("Abbrechen", color = Pocket.Dim, fontSize = 14.sp) }
        else if (onClose != null) IconButton(onClose) { Icon(painterResource(R.drawable.ic_close), "Schließen", Modifier.size(20.dp), tint = Pocket.Dim) }
    }
}

/** What people need to know where they are: the site and the way on it, without the parts every address has. */
private fun shortAddress(url: String) = url.removePrefix("https://").removePrefix("http://").removePrefix("www.").trimEnd('/')

/** Which part of the page is on screen, and how big. */
@Stable
private class Lens {
    var zoom by mutableFloatStateOf(1f)
    var shift by mutableStateOf(Offset.Zero)
    var tap by mutableStateOf(Offset.Zero)
    var taps by mutableIntStateOf(0)
    private var area = Size.Zero
    private var page = Size.Zero

    /** One pixel of the picture on the phone, when all of its width is visible. */
    private val fit get() = if (page.width > 0) area.width / page.width else 1f
    private val whole get() = page * (fit * zoom)

    fun sees(area: Size, page: Size) {
        val smaller = area.height < this.area.height
        this.area = area
        this.page = page
        // The keyboard takes half of the screen. What was tapped must stay in sight.
        if (smaller && taps > 0) shift = shift.copy(y = area.height / 2 - tap.y * whole.height)
        shift = kept(shift)
    }

    private fun kept(o: Offset) = Offset(
        o.x.coerceIn(min(0f, area.width - whole.width), 0f),
        // A page that is lower than the screen sits at the top.
        o.y.coerceIn(min(0f, area.height - whole.height), 0f),
    )

    fun pinch(center: Offset, by: Float, pan: Offset) {
        val next = (zoom * by).coerceIn(1f, 6f)
        val at = (center - shift) / zoom
        zoom = next
        shift = kept(center - at * next + pan)
    }

    /** Moves the view and returns what is left, because it is at its edge. */
    fun move(by: Offset): Offset {
        val before = shift
        shift = kept(shift + by)
        return by - (shift - before)
    }

    fun placeOf(o: Offset) = Offset(((o.x - shift.x) / whole.width).coerceIn(0f, 1f), ((o.y - shift.y) / whole.height).coerceIn(0f, 1f))
    fun partOf(o: Offset) = Offset(o.x / whole.width, o.y / whole.height)
    fun isOnPage(o: Offset) = whole.height > 0 && o.y - shift.y <= whole.height
    val size get() = whole
}

/** The picture of the page. One finger taps and scrolls, two zoom, and a long press drags something on the page. */
@Composable
private fun Page(browser: PcBrowser, page: PcPage, lens: Lens, onTap: () -> Unit) {
    val picture = page.picture ?: return
    val image = remember(picture) { picture.asImageBitmap() }
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    val ring = remember { Animatable(1f) }
    var ringAt by remember { mutableStateOf(Offset.Zero) }
    fun mark(at: Offset) {
        ringAt = at
        scope.launch {
            ring.snapTo(0f)
            ring.animateTo(1f, tween(450))
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds().semantics { contentDescription = "Browser vom PC" }) {
        val area = Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat())
        remember(area, picture) { lens.sees(area, Size(picture.width.toFloat(), picture.height.toFloat())) }
        Canvas(
            Modifier.fillMaxSize().pointerInput(Unit) {
                var glide: Job? = null
                awaitEachGesture {
                    val down = awaitFirstDown()
                    glide?.cancel()
                    val from = down.position
                    val slop = viewConfiguration.touchSlop
                    val speed = VelocityTracker()
                    var moved = false
                    var several = false
                    var held = false
                    var last = from

                    /** At its edge, the view hands the rest over to the page. */
                    fun scroll(by: Offset) {
                        val rest = lens.partOf(lens.move(by))
                        if (rest != Offset.Zero) lens.placeOf(from).let { browser.scroll(it.x, it.y, rest.x, rest.y) }
                    }
                    while (true) {
                        val event = try {
                            if (moved || several || held) awaitPointerEvent()
                            else withTimeout((viewConfiguration.longPressTimeoutMillis - (android.os.SystemClock.uptimeMillis() - down.uptimeMillis)).coerceAtLeast(1)) { awaitPointerEvent() }
                        } catch (_: PointerEventTimeoutCancellationException) {
                            // Now the finger holds what lies below it: a slider, a map or the start of some text.
                            held = true
                            view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            lens.placeOf(from).let { browser.point("press", it.x, it.y) }
                            mark(from)
                            continue
                        }
                        val fingers = event.changes.filter { it.pressed }
                        if (fingers.size > 1 && !held) {
                            several = true
                            lens.pinch(event.calculateCentroid(useCurrent = false), event.calculateZoom(), event.calculatePan())
                        } else if (fingers.size == 1) {
                            val finger = fingers[0]
                            speed.addPosition(finger.uptimeMillis, finger.position)
                            last = finger.position
                            if (held) lens.placeOf(last).let { browser.point("move", it.x, it.y) }
                            else if (!several) {
                                if (moved) scroll(finger.positionChange())
                                else if ((last - from).getDistance() > slop) moved = true
                            }
                        }
                        event.changes.forEach { it.consume() }
                        if (fingers.isEmpty()) break
                    }
                    if (held) lens.placeOf(last).let { browser.point("lift", it.x, it.y) }
                    else if (!several && !moved && lens.isOnPage(from)) {
                        val place = lens.placeOf(from)
                        lens.tap = place
                        lens.taps++
                        mark(from)
                        onTap()
                        browser.point("tap", place.x, place.y)
                    } else if (moved && !several) {
                        val v = speed.calculateVelocity()
                        if (max(kotlin.math.abs(v.x), kotlin.math.abs(v.y)) > 300) glide = scope.launch {
                            var x = 0f
                            var y = 0f
                            launch { AnimationState(0f, v.x).animateDecay(exponentialDecay(1.6f)) { scroll(Offset(value - x, 0f)).also { x = value } } }
                            AnimationState(0f, v.y).animateDecay(exponentialDecay(1.6f)) { scroll(Offset(0f, value - y)).also { y = value } }
                        }
                    }
                }
            },
        ) {
            page.frame // Every new picture is painted into the same bitmap.
            val size = lens.size
            drawImage(
                image, dstOffset = IntOffset(lens.shift.x.roundToInt(), lens.shift.y.roundToInt()), dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()),
                filterQuality = FilterQuality.Medium,
            )
            // The PC answers a moment later. This shows at once that the tap has arrived.
            if (ring.value < 1f) drawCircle(Pocket.Accent.copy(alpha = 0.55f * (1 - ring.value)), (10 + 16 * ring.value).dp.toPx(), ringAt)
        }
    }
}

/** What is wrong, and a button when the PC can do something about it. */
@Composable
private fun Message(page: PcPage, browser: PcBrowser) = Column(Modifier.fillMaxSize().padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
    if (page.state.isEmpty() && !page.late) {
        Burst(26.dp)
        Text("Verbinde mit dem Browser am PC…", Modifier.padding(top = 16.dp), color = Pocket.Dim, fontSize = 14.5.sp)
        return@Column
    }
    val text = when {
        page.state.isEmpty() -> "Dein PC antwortet nicht. Er muss an sein und Internet haben."
        page.state == "blank" -> "Neuer Tab. Tipp oben eine Adresse oder Suche ein."
        else -> page.text.ifEmpty { "Lade…" }
    }
    Icon(painterResource(R.drawable.ic_globe), null, Modifier.size(30.dp), tint = Pocket.Dim)
    Text(text, Modifier.padding(top = 14.dp).widthIn(max = 320.dp), color = Pocket.Text, fontSize = 15.sp, lineHeight = 21.sp, textAlign = TextAlign.Center)
    if (page.way.isNotEmpty()) Button({ browser.steer(page.way) }, Modifier.padding(top = 18.dp).heightIn(min = 46.dp), shape = RoundedCornerShape(14.dp)) {
        Text(if (page.way == "open") "Browser öffnen" else "Nach vorne holen", fontSize = 15.sp)
    }
}

private const val MARK = "\u200B"

// Like PasswordVisualTransformation, but the mark gets no dot.
private val Dots = VisualTransformation { TransformedText(AnnotatedString(it.text.map { c -> if (c == MARK[0]) c else '•' }.joinToString("")), OffsetMapping.Identity) }

/** What has to happen on the PC so the text there becomes [now] as well: so many times backspace, then these letters. */
fun edits(before: String, now: String): Pair<Int, String> {
    var same = before.commonPrefixWith(now).length
    if (same > 0 && before.getOrNull(same - 1)?.isHighSurrogate() == true) same--
    val gone = before.substring(same)
    // One backspace takes a whole sign, also one that is made of several letters.
    val signs = BreakIterator.getCharacterInstance().apply { setText(gone) }
    var count = 0
    while (signs.next() != BreakIterator.DONE) count++
    return count to now.substring(same)
}

/** Writes on the PC while the user writes here. The line shows it at once, the page a moment later. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Keys(browser: PcBrowser, secret: Boolean, taps: Int, onClose: () -> Unit) {
    val here = remember { FocusRequester() }
    // The mark in front can be deleted. That is how the backspace is heard when nothing is left here.
    fun empty() = TextFieldValue(MARK, TextRange(1))
    var line by remember(taps, secret) { mutableStateOf(empty()) }
    var had by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { here.requestFocus() }
    // Whoever puts the keyboard away is done writing.
    val shown = WindowInsets.isImeVisible
    var seen by remember { mutableStateOf(false) }
    LaunchedEffect(shown) { if (shown) seen = true else if (seen) onClose() }
    fun enter() {
        browser.key("enter")
        line = empty()
    }
    Column(Modifier.fillMaxWidth().background(Pocket.Side).padding(top = 8.dp)) {
        Row(Modifier.fillMaxWidth().padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            val shape = RoundedCornerShape(12.dp)
            BasicTextField(
                line,
                { now ->
                    if (now.text.startsWith(MARK)) {
                        val (back, text) = edits(line.text.drop(1), now.text.drop(1))
                        browser.key("backspace", back)
                        browser.type(text)
                        // Everything has already arrived over there, so a long text may start anew here.
                        line = if (now.text.length > 2000) empty() else if (now.selection.min < 1) now.copy(selection = TextRange(1, max(1, now.selection.max))) else now
                    } else {
                        browser.key("backspace", edits(line.text.drop(1), "").first.coerceAtLeast(1))
                        browser.type(now.text)
                        line = TextFieldValue(MARK + now.text, TextRange(1 + now.text.length))
                    }
                },
                Modifier.weight(1f).focusRequester(here).onFocusChanged { if (it.isFocused) had = true else if (had) onClose() },
                textStyle = TextStyle(color = Pocket.Text, fontSize = 15.sp), singleLine = true, cursorBrush = SolidColor(Pocket.Accent),
                visualTransformation = if (secret) Dots else VisualTransformation.None,
                keyboardOptions = if (secret) KeyboardOptions(KeyboardCapitalization.None, false, KeyboardType.Password, ImeAction.Send)
                else KeyboardOptions(KeyboardCapitalization.None, imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { enter() }),
                decorationBox = { field ->
                    Box(Modifier.clip(shape).background(Pocket.Card, shape).heightIn(min = 42.dp).padding(horizontal = 14.dp, vertical = 11.dp), contentAlignment = Alignment.CenterStart) {
                        if (line.text == MARK) Text(if (secret) "Passwort am PC eintippen" else "Am PC schreiben", color = Pocket.Dim, fontSize = 15.sp, maxLines = 1)
                        field()
                    }
                },
            )
            IconButton(::enter) { Icon(painterResource(R.drawable.ic_enter), "Enter", Modifier.size(20.dp), tint = Pocket.Text) }
        }
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp, vertical = 4.dp)) {
            Cap("Tab") {
                browser.key("tab")
                line = empty()
            }
            Cap("Esc") { browser.key("escape") }
            for ((sign, name) in listOf("←" to "left", "→" to "right", "↑" to "up", "↓" to "down")) Cap(sign) {
                browser.key(name)
                // From here on the end of this line is not where the PC writes.
                line = empty()
            }
            Cap("Entf") { browser.key("delete") }
        }
    }
}

@Composable
private fun RowScope.Cap(text: String, onClick: () -> Unit) = Box(
    Modifier.padding(horizontal = 3.dp).clip(RoundedCornerShape(9.dp)).background(Pocket.Card, RoundedCornerShape(9.dp)).clickable(role = Role.Button, onClick = onClick).height(38.dp).widthIn(min = 46.dp)
        .padding(horizontal = 12.dp),
    contentAlignment = Alignment.Center,
) { Text(text, color = Pocket.Text, fontSize = 14.sp, fontWeight = FontWeight.Medium) }

@Composable
private fun Question(question: PcQuestion, browser: PcBrowser) = AlertDialog(
    onDismissRequest = {}, containerColor = Pocket.Card,
    title = { Text(question.title.ifEmpty { "Hinweis am PC" }) },
    text = { Text(question.text.ifEmpty { "Am PC ist ein Fenster offen, zum Beispiel um eine Datei auszuwählen. Bedienen kannst du es nur dort." }) },
    confirmButton = {
        if (question.buttons.isEmpty()) TextButton({ browser.steer("reply") }) { Text("Schließen", color = Pocket.AccentText) }
        question.buttons.forEachIndexed { i, name -> TextButton({ browser.steer("reply", i) }) { Text(name, color = if (i == 0) Pocket.AccentText else Pocket.Text) } }
    },
)
