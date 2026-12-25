package me.hezy.connect

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/** Claude's list of steps under its latest message, as in the PC app. Lists of earlier turns fold up to one line. */
@Composable
fun StepsCard(plan: Line.Plan) {
    var open by rememberSaveable(plan.current) { mutableStateOf(plan.current) }
    val steps = plan.steps
    val done = steps.items.count { it.state == "completed" }
    val shape = RoundedCornerShape(16.dp)
    Column(
        Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp).clip(shape).background(Pocket.Side, shape).border(1.dp, Pocket.CardEdge, shape)
            .clickable(onClickLabel = if (open) "Einklappen" else "Schritte zeigen") { open = !open }.animateContentSize(),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = if (open) 6.dp else 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (open && steps.intro.isNotEmpty()) steps.intro else if (done == steps.items.size) "$done Schritte erledigt" else "$done von ${steps.items.size} Schritten",
                Modifier.weight(1f), fontSize = if (open) 15.sp else 14.sp, lineHeight = 21.sp, fontWeight = if (open) FontWeight.SemiBold else FontWeight.Normal,
                color = if (open) Pocket.Text else Pocket.Dim,
            )
            Icon(painterResource(R.drawable.ic_right), null, Modifier.padding(start = 8.dp).size(16.dp).rotate(if (open) 90f else 0f), tint = Pocket.Dim)
        }
        if (open) Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) { steps.items.forEach { StepRow(it) } }
    }
}

/** One step: a turning ring for the one Claude is at, a dashed one for what is to come, a tick for what is done. */
@Composable
fun StepRow(step: Step, modifier: Modifier = Modifier) = Row(modifier.fillMaxWidth().padding(vertical = 5.dp)) {
    val state = when (step.state) {
        "completed" -> "Erledigt"
        "in_progress" -> "Läuft"
        else -> "Offen"
    }
    Box(Modifier.padding(top = 2.dp).size(17.dp).semantics { contentDescription = state }, contentAlignment = Alignment.Center) {
        when (step.state) {
            "completed" -> Icon(painterResource(R.drawable.ic_check), null, Modifier.size(17.dp), tint = Pocket.Dim)
            "in_progress" -> Spinner(15.dp)
            else -> Ahead(15.dp)
        }
    }
    Text(step.text, Modifier.padding(start = 12.dp), fontSize = 14.5.sp, lineHeight = 21.sp, color = if (step.state == "completed") Pocket.Dim else Pocket.Text)
}

/** What Claude is writing right now. New words flow in evenly, although they come in parcels. */
@Composable
fun WritingLine(text: String) {
    var shown by remember { mutableIntStateOf((text.length - 60).coerceAtLeast(0)) }
    val now by rememberUpdatedState(text)
    LaunchedEffect(Unit) {
        while (true) {
            // A new text starts over.
            if (shown > now.length) shown = 0
            if (shown < now.length) shown = (shown + 1 + (now.length - shown) / 7).coerceAtMost(now.length)
            delay(32)
        }
    }
    Box(Modifier.fillMaxWidth().padding(top = 10.dp)) { Markdown(text.take(shown.coerceAtMost(text.length)).ifEmpty { " " }) }
}
