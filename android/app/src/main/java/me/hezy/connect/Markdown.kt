package me.hezy.connect

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withAnnotation
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** Claude's Markdown, cut into what gets its own line on screen. */
sealed interface Block {
    data class Heading(val level: Int, val text: String) : Block
    data class Paragraph(val text: String) : Block
    /** [mark] is the bullet or number, [depth] how far it is indented. */
    data class Item(val mark: String, val depth: Int, val text: String) : Block
    data class Quote(val text: String) : Block
    data class Table(val rows: List<List<String>>) : Block
    data class Code(val part: Part.Code) : Block
    data object Rule : Block
}

private val HEAD = Regex("""^(#{1,6})\s+(.+?)\s*#*$""")
private val ITEM = Regex("""^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$""")
private val RULE = Regex("""^\s*([-*_])(\s*\1){2,}\s*$""")
private val DIVIDER = Regex("""^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$""")

private fun cells(line: String) = line.trim().removePrefix("|").removeSuffix("|").split(Regex("""(?<!\\)\|""")).map { it.trim().replace("\\|", "|") }

fun blocks(text: String): List<Block> = parts(text).flatMap { part ->
    when (part) {
        is Part.Code -> listOf(Block.Code(part))
        is Part.Prose -> prose(part.text.lines())
    }
}

private fun prose(lines: List<String>): List<Block> = buildList {
    val open = StringBuilder() // The paragraph that is being collected.
    fun close() {
        if (open.isNotBlank()) add(Block.Paragraph(open.toString().trim()))
        open.clear()
    }
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val head = HEAD.find(line)
        val item = ITEM.find(line)
        when {
            line.isBlank() -> close()
            head != null -> {
                close()
                add(Block.Heading(head.groupValues[1].length, head.groupValues[2]))
            }
            RULE.matches(line) -> {
                close()
                add(Block.Rule)
            }
            '|' in line && i + 1 < lines.size && '-' in lines[i + 1] && '|' in lines[i + 1] && DIVIDER.matches(lines[i + 1]) -> {
                close()
                val rows = mutableListOf(cells(line))
                i += 2
                while (i < lines.size && '|' in lines[i]) rows += cells(lines[i++])
                add(Block.Table(rows))
                continue
            }
            item != null -> {
                close()
                val (space, mark, rest) = item.destructured
                // What follows without a mark of its own still belongs to the point.
                val more = StringBuilder(rest)
                while (i + 1 < lines.size && lines[i + 1].startsWith(" ") && lines[i + 1].isNotBlank() && ITEM.find(lines[i + 1]) == null) more.append('\n').append(lines[++i].trim())
                add(Block.Item(if (mark[0].isDigit()) "${mark.dropLast(1)}." else "•", (space.replace("\t", "    ").length / 2).coerceAtMost(4), more.toString()))
            }
            line.startsWith(">") -> {
                close()
                val said = mutableListOf(line)
                while (i + 1 < lines.size && lines[i + 1].startsWith(">")) said += lines[++i]
                add(Block.Quote(said.joinToString("\n") { it.removePrefix(">").trim() }))
            }
            else -> open.append(if (open.isEmpty()) "" else "\n").append(line.trimEnd())
        }
        i++
    }
    close()
}

private val INLINE = Regex(
    """`([^`\n]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\n]+?)\*(?![\w*])|\[([^\]\n]+)]\((https?://[^\s)]+)\)|(https?://[^\s<>"']*[^\s<>"'.,;:!?)\]])|~~([^~\n]+)~~""",
)

/** `code`, **bold**, *italic*, ~~gone~~ and links. */
fun inline(text: String): AnnotatedString = buildAnnotatedString { inline(text) }

private fun AnnotatedString.Builder.inline(text: String) {
    fun link(url: String, label: String) =
        withLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = Pocket.Blue, textDecoration = TextDecoration.Underline)))) { append(label) }
    var at = 0
    for (match in INLINE.findAll(text)) {
        append(text, at, match.range.first)
        val (code, bold, italic, label, target, url, gone) = match.destructured
        when {
            code.isNotEmpty() -> withAnnotation(CODE, "") {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 0.86.em, color = Pocket.AccentText)) { append(code) }
            }
            bold.isNotEmpty() -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { inline(bold) }
            italic.isNotEmpty() -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { inline(italic) }
            label.isNotEmpty() -> link(target, label)
            url.isNotEmpty() -> link(url, url)
            else -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { append(gone) }
        }
        at = match.range.last + 1
    }
    append(text, at, text.length)
}

private const val CODE = "code"

/** Rounded boxes behind the code in a text. A plain background would be as high as the whole line. */
private fun Modifier.codeBoxes(text: AnnotatedString, layout: () -> TextLayoutResult?): Modifier {
    val codes = text.getStringAnnotations(CODE, 0, text.length)
    return if (codes.isEmpty()) this else drawBehind {
        val done = layout() ?: return@drawBehind
        val em = done.layoutInput.style.fontSize.toPx()
        val room = 2.dp.toPx()
        for (code in codes) {
            for (line in done.getLineForOffset(code.start)..done.getLineForOffset(code.end - 1)) {
                val from = if (code.start <= done.getLineStart(line)) done.getLineLeft(line) else done.getHorizontalPosition(code.start, true)
                val to = if (code.end >= done.getLineEnd(line, true)) done.getLineRight(line) else done.getHorizontalPosition(code.end, true)
                val base = done.getLineBaseline(line)
                drawRoundRect(Pocket.Card, Offset(from - room, base - em * 0.95f), Size(to - from + 2 * room, em * 1.28f), CornerRadius(5.dp.toPx()))
            }
        }
    }
}

/** What Claude wrote, across the full width. */
@Composable
fun Markdown(text: String, modifier: Modifier = Modifier, small: Boolean = false) {
    val blocks = remember(text) { blocks(text) }
    val size = if (small) 14.5.sp else 16.5.sp
    val line = if (small) 21.sp else 25.sp

    @Composable
    fun prose(text: String, modifier: Modifier = Modifier) {
        val styled = remember(text) { inline(text) }
        var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
        Text(
            styled, modifier.codeBoxes(styled) { layout }, fontFamily = ClaudeFont, fontSize = size, lineHeight = line, letterSpacing = 0.sp,
            onTextLayout = { layout = it },
        )
    }

    Column(modifier.fillMaxWidth()) {
        blocks.forEachIndexed { i, block ->
            val above = blocks.getOrNull(i - 1)
            val gap = when {
                i == 0 -> 0.dp
                block is Block.Item && above is Block.Item -> 5.dp
                block is Block.Heading -> 18.dp
                above is Block.Heading -> 6.dp
                else -> 11.dp
            }
            val top = Modifier.padding(top = gap)
            when (block) {
                is Block.Paragraph -> prose(block.text, top)
                is Block.Heading -> Text(
                    remember(block) { inline(block.text) }, top.semantics { heading() }, fontFamily = ClaudeFont, fontWeight = FontWeight.Bold,
                    fontSize = if (small) 15.5.sp else listOf(22, 20, 18).getOrElse(block.level - 1) { 17 }.sp, lineHeight = if (small) 21.sp else 27.sp,
                )
                is Block.Item -> Row(top.padding(start = 14.dp * block.depth)) {
                    Text(block.mark, Modifier.width(if (block.mark.length > 2) 28.dp else 20.dp), color = Pocket.Dim, fontFamily = ClaudeFont, fontSize = size, lineHeight = line)
                    prose(block.text, Modifier.weight(1f))
                }
                is Block.Quote -> Row(top.height(IntrinsicSize.Min)) {
                    Box(Modifier.width(3.dp).fillMaxHeight().background(Pocket.CardEdge, RoundedCornerShape(2.dp)))
                    prose(block.text, Modifier.padding(start = 12.dp))
                }
                is Block.Rule -> HorizontalDivider(top.padding(vertical = 4.dp), color = Pocket.CardEdge)
                is Block.Code -> CodeBlock(block.part, top)
                is Block.Table -> Table(block, top)
            }
        }
    }
}

@Composable
private fun Table(table: Block.Table, modifier: Modifier) {
    val count = table.rows.maxOf { it.size }
    // Measuring every cell first would be exact, but this is close enough and cheap.
    val widths = remember(table) { List(count) { c -> (table.rows.maxOf { it.getOrNull(c)?.length ?: 0 } * 7.6f + 26).coerceIn(64f, 230f).dp } }
    Box(modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        Column(Modifier.clip(RoundedCornerShape(10.dp)).border(1.dp, Pocket.CardEdge, RoundedCornerShape(10.dp))) {
            table.rows.forEachIndexed { r, row ->
                if (r > 0) HorizontalDivider(Modifier.width(widths.reduce { a, b -> a + b }), color = Pocket.Line)
                Row(Modifier.background(if (r == 0) Pocket.Side else Pocket.Back), Arrangement.Start) {
                    widths.forEachIndexed { c, width ->
                        val cell = row.getOrNull(c).orEmpty()
                        Text(
                            remember(cell) { inline(cell) }, Modifier.width(width).padding(horizontal = 12.dp, vertical = 8.dp),
                            fontSize = 14.sp, lineHeight = 19.sp, fontWeight = if (r == 0) FontWeight.SemiBold else FontWeight.Normal,
                        )
                    }
                }
            }
        }
    }
}
