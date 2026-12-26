package me.hezy.connect

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI

/** Claude's spark, which turns and breathes while Claude works. */
@Composable
fun Burst(size: Dp, modifier: Modifier = Modifier) {
    val motion = rememberInfiniteTransition(label = "burst")
    val turn by motion.animateFloat(0f, 360f, infiniteRepeatable(tween(9000, easing = LinearEasing)), label = "turn")
    val beat by motion.animateFloat(0.8f, 1f, infiniteRepeatable(tween(750, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "beat")
    Icon(
        painterResource(R.drawable.ic_spark), null,
        modifier.size(size).graphicsLayer {
            rotationZ = turn
            scaleX = beat
            scaleY = beat
        },
        tint = Pocket.Spark,
    )
}

/** A ring that turns, for the step Claude is at. */
@Composable
fun Spinner(size: Dp, modifier: Modifier = Modifier, color: Color = Pocket.Text) {
    val turn by rememberInfiniteTransition(label = "spinner").animateFloat(0f, 360f, infiniteRepeatable(tween(1100, easing = LinearEasing)), label = "turn")
    Canvas(modifier.size(size)) {
        val line = 1.6.dp.toPx()
        val inset = Offset(line / 2, line / 2)
        val box = Size(this.size.width - line, this.size.height - line)
        drawArc(color.copy(alpha = 0.22f), 0f, 360f, false, inset, box, style = Stroke(line))
        drawArc(color, turn, 100f, false, inset, box, style = Stroke(line, cap = StrokeCap.Round))
    }
}

/** A dashed ring, for steps that are still to come. */
@Composable
fun Ahead(size: Dp, modifier: Modifier = Modifier) = Canvas(modifier.size(size)) {
    val line = 1.5.dp.toPx()
    val part = (this.size.minDimension - line) * Math.PI.toFloat() / 20
    drawCircle(Pocket.Dim, (this.size.minDimension - line) / 2, style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(part * 1.15f, part * 0.85f))))
}

/** A line to tap, with a symbol in front. */
@Composable
fun Entry(
    icon: Int?, text: String, modifier: Modifier = Modifier, note: String = "", tint: Color = Pocket.Dim, color: Color = Pocket.Text, enabled: Boolean = true,
    end: @Composable RowScope.() -> Unit = {}, onClick: () -> Unit,
) = Row(
    modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .alpha(if (enabled) 1f else 0.5f).heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    if (icon != null) Icon(painterResource(icon), null, Modifier.padding(end = 12.dp).size(20.dp), tint = tint)
    Column(Modifier.weight(1f)) {
        Text(text, color = color, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (note.isNotEmpty()) Text(note, color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    end()
}

/** The small grey title above a group. */
@Composable
fun Label(text: String, modifier: Modifier = Modifier) = Text(
    text, modifier.padding(horizontal = 12.dp).padding(top = 16.dp, bottom = 6.dp).semantics { heading() },
    color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis,
)

/** A small rounded button with a symbol, as below the text field on the PC. [says]: what the symbol means, where the text does not say it. */
@Composable
fun Pill(
    icon: Int?, text: String, modifier: Modifier = Modifier, color: Color = Pocket.Dim, back: Color = Color.Transparent, says: String? = null, tint: Color = color, onClick: () -> Unit,
) = Row(
    modifier.clip(RoundedCornerShape(10.dp)).background(back, RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick).heightIn(min = 40.dp).padding(horizontal = 9.dp),
    horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
) {
    if (icon != null) Icon(painterResource(icon), says, Modifier.size(17.dp), tint = tint)
    Text(text, color = color, fontSize = 13.5.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Sheet(title: String, onClose: () -> Unit, content: @Composable ColumnScope.() -> Unit) = ModalBottomSheet(
    onDismissRequest = onClose, modifier = Modifier.statusBarsPadding(), sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = Pocket.Side, contentColor = Pocket.Text, tonalElevation = 0.dp,
) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(start = 8.dp, end = 8.dp, bottom = 16.dp)) {
        Text(title, Modifier.padding(horizontal = 12.dp).padding(bottom = 8.dp).semantics { heading() }, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        content()
    }
}

@Composable
fun Hint(text: String, modifier: Modifier = Modifier) = Text(text, modifier.padding(horizontal = 12.dp, vertical = 8.dp), color = Pocket.Dim, fontSize = 13.5.sp, lineHeight = 19.sp)

/** A line that switches something on or off. */
@Composable
fun Toggle(icon: Int?, text: String, on: Boolean, note: String = "", enabled: Boolean = true, onChange: (Boolean) -> Unit) = Row(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).toggleable(on, enabled, Role.Switch, onChange).alpha(if (enabled) 1f else 0.5f)
        .heightIn(min = 54.dp).padding(horizontal = 12.dp, vertical = 7.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    if (icon != null) Icon(painterResource(icon), null, Modifier.padding(end = 12.dp).size(20.dp), tint = Pocket.Dim)
    Column(Modifier.weight(1f).padding(end = 12.dp)) {
        Text(text, fontSize = 15.sp, lineHeight = 20.sp)
        if (note.isNotEmpty()) Text(note, color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp)
    }
    Switch(
        on, null,
        colors = SwitchDefaults.colors(
            checkedThumbColor = Color.White, checkedTrackColor = Pocket.Accent, uncheckedThumbColor = Pocket.Dim, uncheckedTrackColor = Pocket.Button, uncheckedBorderColor = Color.Transparent,
        ),
    )
}

/** A few options next to each other, of which one is picked. */
@Composable
fun <T> Choice(options: List<Pair<T, String>>, now: T?, modifier: Modifier = Modifier, back: Color = Pocket.Back, icon: (T) -> Int? = { null }, onPick: (T) -> Unit) =
    Row(modifier.fillMaxWidth().padding(horizontal = 12.dp).clip(RoundedCornerShape(12.dp)).background(back, RoundedCornerShape(12.dp)).padding(3.dp)) {
        options.forEach { (value, name) ->
            val on = value == now
            Box(
                Modifier.weight(if (name.length > 7) 1.35f else 1f).clip(RoundedCornerShape(10.dp)).background(if (on) Pocket.Button else Color.Transparent, RoundedCornerShape(10.dp))
                    .selectable(on, role = Role.RadioButton) { if (!on) onPick(value) }.heightIn(min = 44.dp),
                contentAlignment = Alignment.Center,
            ) {
                val color = if (on) Pocket.Text else Pocket.Dim
                val sign = icon(value)
                Column(Modifier.padding(vertical = if (sign == null) 0.dp else 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    if (sign != null) Icon(painterResource(sign), null, Modifier.padding(bottom = 5.dp).size(19.dp), tint = color)
                    Text(name, color = color, fontSize = 13.sp, maxLines = 1, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal)
                }
            }
        }
    }
