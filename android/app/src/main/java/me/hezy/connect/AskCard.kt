package me.hezy.connect

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** A prompt, plan or question that waits for the user, right above the text field. The oldest open one comes first. */
@Composable
fun AskCard(asks: List<Ask>, onAnswer: (Ask, Boolean, Map<String, String>?, Boolean) -> Unit) {
    val ask = asks.firstOrNull { it.allowed == null } ?: asks.firstOrNull() ?: return
    // The text field below needs its room while the keyboard is open.
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val waiting = asks.count { it.allowed == null }
    // A new prompt starts scrolled to the top.
    key(ask.id) {
        val picked = remember { mutableStateMapOf<String, List<String>>() }
        Surface(
            Modifier.fillMaxWidth().padding(horizontal = 10.dp).padding(top = 6.dp).semantics { liveRegion = LiveRegionMode.Polite },
            shape = RoundedCornerShape(18.dp), color = Pocket.Side, contentColor = Pocket.Text, border = BorderStroke(1.dp, Pocket.CardEdge),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        when (ask.kind) {
                            AskKind.Permission -> "${ask.tool} erlauben?"
                            AskKind.Plan -> "Claude hat einen Plan"
                            AskKind.Question -> "Claude fragt dich"
                        },
                        Modifier.weight(1f).semantics { heading() }, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis,
                    )
                    if (waiting > 1) Text("1 von $waiting", color = Pocket.Dim, fontSize = 13.sp)
                }
                Column(
                    Modifier.weight(1f, fill = false).heightIn(max = if (typing) 110.dp else if (ask.kind == AskKind.Permission) 260.dp else 380.dp).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    when (ask.kind) {
                        AskKind.Permission -> {
                            if (ask.title.isNotEmpty()) Text(ask.title, color = Pocket.Dim, fontSize = 14.sp, lineHeight = 19.sp)
                            // Wrapped, so nothing of a long command hides off screen.
                            if (ask.body.isNotEmpty()) CodeBlock(Part.Code(ask.lang, ask.body), wrap = true, back = Pocket.Back)
                        }
                        AskKind.Plan -> Markdown(ask.body, small = true)
                        AskKind.Question -> ask.questions.forEach { q ->
                            Question(q, picked[q.question].orEmpty(), ask.allowed == null) { label ->
                                val now = picked[q.question].orEmpty()
                                picked[q.question] = if (!q.multi) listOf(label) else if (label in now) now - label else now + label
                            }
                        }
                    }
                }
                if (ask.cut) Text("Zu lang, um alles zu zeigen. Der Rest steht auf deinem PC.", color = Pocket.Red, fontSize = 13.sp)
                if (ask.allowed == null) {
                    val question = ask.kind == AskKind.Question
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedButton(
                            { onAnswer(ask, false, null, false) }, Modifier.weight(1f).heightIn(min = 46.dp), shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = Pocket.Text), border = BorderStroke(1.dp, Pocket.CardEdge),
                        ) { Text(if (question) "Überspringen" else if (ask.kind == AskKind.Plan) "Noch nicht" else "Ablehnen", fontSize = 15.sp, maxLines = 1) }
                        Button(
                            { onAnswer(ask, true, if (question) ask.questions.associate { it.question to picked[it.question].orEmpty().joinToString(", ") } else null, false) },
                            Modifier.weight(1f).heightIn(min = 46.dp), shape = RoundedCornerShape(12.dp),
                            enabled = !question || ask.questions.all { !picked[it.question].isNullOrEmpty() },
                        ) { Text(if (question) "Antworten" else if (ask.kind == AskKind.Plan) "Plan annehmen" else "Erlauben", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1) }
                    }
                    if (ask.always.isNotEmpty()) Column(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).border(1.dp, Pocket.CardEdge, RoundedCornerShape(12.dp))
                            .clickable(role = Role.Button) { onAnswer(ask, true, null, true) }.heightIn(min = 46.dp).padding(horizontal = 14.dp, vertical = 8.dp),
                        Arrangement.Center,
                    ) {
                        Text("Immer erlauben", fontSize = 15.sp, lineHeight = 20.sp)
                        // What exactly, because it stays that way.
                        Text(ask.always, color = Pocket.Dim, fontSize = 12.5.sp, lineHeight = 17.sp, maxLines = 4, overflow = TextOverflow.Ellipsis)
                    }
                    if (ask.kind != AskKind.Permission) Text("Oder schreib unten deine eigene Antwort.", color = Pocket.Dim, fontSize = 13.sp)
                } else {
                    Row(Modifier.heightIn(min = 46.dp), verticalAlignment = Alignment.CenterVertically) {
                        Burst(16.dp)
                        Text(if (ask.allowed) "Kommt an deinem PC an…" else "Abgelehnt, sag es deinem PC…", Modifier.padding(start = 12.dp), color = Pocket.Dim, fontSize = 14.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun Question(q: Question, picked: List<String>, open: Boolean, onPick: (String) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(q.question, fontSize = 15.sp, lineHeight = 21.sp)
        if (q.multi) Text("Mehrere möglich", color = Pocket.Dim, fontSize = 12.5.sp)
        q.options.forEach { option ->
            val on = option.label in picked
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (on) Pocket.Button else Pocket.Back, RoundedCornerShape(12.dp))
                    .border(1.dp, if (on) Pocket.Accent else Pocket.CardEdge, RoundedCornerShape(12.dp))
                    .selectable(on, enabled = open, role = if (q.multi) Role.Checkbox else Role.RadioButton) { onPick(option.label) }
                    .heightIn(min = 46.dp).padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(option.label, fontSize = 14.5.sp, lineHeight = 19.sp, fontWeight = FontWeight.Medium)
                    if (option.text.isNotEmpty() && option.text != option.label) Text(option.text, color = Pocket.Dim, fontSize = 13.sp, lineHeight = 17.sp)
                }
                if (on) Icon(painterResource(R.drawable.ic_check), null, Modifier.padding(start = 8.dp).size(18.dp), tint = Pocket.AccentText)
            }
        }
    }
}
