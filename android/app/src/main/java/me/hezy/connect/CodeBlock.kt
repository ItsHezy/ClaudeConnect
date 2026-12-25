package me.hezy.connect

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/** A message is a run of ordinary text and fenced code. */
sealed interface Part {
    data class Prose(val text: String) : Part
    data class Code(val lang: String, val code: String) : Part
}

// The closing fence may be missing when a message was cut.
private val FENCE = Regex("""(?m)^[ \t]*```([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:\n?^[ \t]*```[ \t]*$|\z)""")

fun parts(text: String): List<Part> = buildList {
    fun prose(from: Int, to: Int) = text.substring(from, to).trim('\n', '\r').let { if (it.isNotBlank()) add(Part.Prose(it)) }
    var at = 0
    for (match in FENCE.findAll(text)) {
        prose(at, match.range.first)
        add(Part.Code(match.groupValues[1].lowercase(), match.groupValues[2].trimEnd('\n')))
        at = match.range.last + 1
    }
    prose(at, text.length)
}

private const val SHORT = 16

@Composable
fun CodeBlock(
    part: Part.Code, modifier: Modifier = Modifier,
    back: Color = Pocket.Code, label: String = part.lang.ifEmpty { "Code" }, wrap: Boolean = false, whole: Boolean = false,
) {
    val colors = MaterialTheme.colorScheme
    val clipboard = LocalClipboardManager.current
    val lines = remember(part.code) { part.code.lines() }
    var open by rememberSaveable { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1_500)
            copied = false
        }
    }
    val shown = if (open || whole || lines.size <= SHORT + 3) part.code else lines.take(SHORT).joinToString("\n")

    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(back, RoundedCornerShape(12.dp))) {
        Row(Modifier.fillMaxWidth().padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), color = colors.onSurfaceVariant, fontSize = 12.sp)
            TextAction(if (copied) "Kopiert" else "Kopieren") {
                clipboard.setText(AnnotatedString(part.code))
                copied = true
            }
        }
        Text(
            remember(shown, part.lang) { highlight(shown, part.lang, PAINT) },
            Modifier.fillMaxWidth().then(if (wrap) Modifier else Modifier.horizontalScroll(rememberScrollState())).padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
            fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp, letterSpacing = 0.sp, softWrap = wrap,
        )
        if (!whole && lines.size > SHORT + 3) TextAction(if (open) "Weniger zeigen" else "Alle ${lines.size} Zeilen zeigen") { open = !open }
    }
}

@Composable
private fun TextAction(label: String, onClick: () -> Unit) = Text(
    label,
    Modifier.clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onClick)
        .heightIn(min = 40.dp).wrapContentHeight().padding(horizontal = 12.dp),
    color = Pocket.Dim, fontSize = 12.5.sp, fontWeight = FontWeight.Medium,
)

private data class Paint(val text: Color, val comment: Color, val keyword: Color, val string: Color, val number: Color, val added: Color, val removed: Color)

private val PAINT = Paint(
    text = Color(0xFFDCDCDC), comment = Color(0xFF8A8A8A), keyword = Color(0xFFD19A9A), string = Color(0xFF9CC48A), number = Color(0xFFD9A867),
    added = Pocket.Green, removed = Pocket.Red,
)

private const val STRING = """"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`"""
private const val REST = """|(\b\d[\w.]*\b)|\b([A-Za-z_]\w*)\b"""
private val C_LIKE = Regex("""(//[^\n]*|/\*[\s\S]*?\*/|<!--[\s\S]*?-->)|($STRING)$REST""")
private val HASH = Regex("""((?<![\w$&{])#[^\n]*)|($STRING)$REST""")
private val HASH_LANGS = setOf("py", "python", "sh", "bash", "shell", "zsh", "yaml", "yml", "toml", "rb", "ruby", "ps1", "powershell", "dockerfile")
private val KEYWORDS = (
    "abstract as async await bool boolean break case catch class const continue data def default del do done echo elif else " +
        "enum esac export extends false False fi final finally float fn for from fun func function if impl implements import in " +
        "int interface is lambda let long match mut new nil None not null object of or and override package pass private protected " +
        "pub public raise return sealed select SELECT FROM WHERE INSERT UPDATE DELETE self static string struct super suspend " +
        "switch then this throw throws trait true True try type typeof undefined use using val var void when where while with yield"
    ).split(' ').toSet()

/** Not a real parser. Good enough to make a snippet easy to read. */
private fun highlight(code: String, lang: String, paint: Paint): AnnotatedString = buildAnnotatedString {
    append(code)
    addStyle(SpanStyle(paint.text), 0, code.length)
    if (lang == "diff" || lang == "patch") {
        var at = 0
        for (line in code.split('\n')) {
            when {
                line.startsWith("+") -> addStyle(SpanStyle(paint.added), at, at + line.length)
                line.startsWith("-") -> addStyle(SpanStyle(paint.removed), at, at + line.length)
                line.startsWith("@@") -> addStyle(SpanStyle(paint.comment), at, at + line.length)
            }
            at += line.length + 1
        }
        return@buildAnnotatedString
    }
    if (lang in setOf("text", "txt", "log")) return@buildAnnotatedString
    for (match in (if (lang in HASH_LANGS) HASH else C_LIKE).findAll(code)) {
        val color = when {
            match.groups[1] != null -> paint.comment
            match.groups[2] != null -> paint.string
            match.groups[3] != null -> paint.number
            match.value in KEYWORDS -> paint.keyword
            else -> continue
        }
        addStyle(SpanStyle(color), match.range.first, match.range.last + 1)
    }
}
