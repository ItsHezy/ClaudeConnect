package me.hezy.connect

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.IOException
import kotlinx.coroutines.launch

/** Codes that go through a server on the web. PCs from before version 3 make the shorter ones. */
private val SERVER_LENGTHS = setOf(8, 12)

@Composable
fun PairScreen(repo: Repo, notice: String?) {
    var code by rememberSaveable { mutableStateOf("") }
    var url by rememberSaveable { mutableStateOf(repo.lastServer) }
    var editServer by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val links = LocalUriHandler.current
    val isWhole = code.length == DirectCode.LENGTH || code.length in SERVER_LENGTHS

    fun submit() {
        if (busy || !isWhole) return
        error = null
        val direct = DirectCode.read(code)
        if (code.length == DirectCode.LENGTH && direct == null) {
            error = "In dem Code ist ein Tippfehler."
            return
        }
        if (direct == null && url.isBlank()) {
            editServer = true
            error = "Ein Code ohne Server hat 16 Zeichen. Für einen kürzeren braucht die App die Adresse deines Servers."
            return
        }
        busy = true
        scope.launch {
            try {
                if (direct != null) repo.pair(direct) else repo.pair(url, code)
            } catch (e: ApiException) {
                error = if (e.status == 403) "Der Code stimmt nicht oder ist abgelaufen. Hol dir von Claude einen neuen." else e.message
            } catch (e: NotWanted) {
                error = e.message
            } catch (e: IOException) {
                error = "Der Server ist nicht erreichbar. Prüf deine Verbindung und die Serveradresse."
            } finally {
                busy = false
            }
        }
    }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(painterResource(R.drawable.ic_clawd), null, Modifier.size(width = 100.dp, height = 64.dp), tint = Color.Unspecified)
        Spacer(Modifier.height(20.dp))
        Text("Mit deinem PC koppeln", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(8.dp))
        Text(
            "Schreib Claude am PC „koppel mein Handy“ und tipp den Code hier ein.",
            Modifier.widthIn(max = 320.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(28.dp))
        Column(Modifier.widthIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(
                value = code,
                onValueChange = { typed ->
                    code = typed.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }.take(DirectCode.LENGTH)
                    error = null
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Code") },
                singleLine = true,
                isError = error != null,
                supportingText = (error ?: notice)?.let { { Text(it) } },
                textStyle = TextStyle(
                    fontFamily = FontFamily.Monospace, fontSize = 20.sp,
                    letterSpacing = 1.sp, textAlign = TextAlign.Center,
                ),
                shape = RoundedCornerShape(16.dp),
                visualTransformation = { groupCode(it.text) },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.Characters,
                    autoCorrectEnabled = false,
                    keyboardType = KeyboardType.Ascii,
                    imeAction = ImeAction.Go,
                ),
                keyboardActions = KeyboardActions(onGo = { submit() }),
            )
            if (editServer) {
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Serveradresse") },
                    singleLine = true,
                    shape = RoundedCornerShape(16.dp),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
                )
            }
            Button(
                onClick = ::submit,
                modifier = Modifier.fillMaxWidth().height(52.dp),
                enabled = !busy && isWhole,
                shape = RoundedCornerShape(16.dp),
            ) {
                if (busy) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                else Text("Koppeln", fontSize = 16.sp)
            }
            Column(Modifier.align(Alignment.CenterHorizontally), horizontalAlignment = Alignment.CenterHorizontally) {
                TextButton(onClick = { runCatching { links.openUri(BuildConfig.PROJECT) } }) { Text("PC noch nicht eingerichtet? So geht’s", color = Pocket.AccentText) }
                if (!editServer) TextButton(onClick = { editServer = true }) { Text("Eigener Server", color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }
    }
}

/** Shows ABCD2345EFGH as "ABCD 2345 EFGH" without putting the spaces into the value. */
private fun groupCode(raw: String): TransformedText {
    val shown = raw.chunked(4).joinToString(" ")
    return TransformedText(
        AnnotatedString(shown),
        object : OffsetMapping {
            override fun originalToTransformed(offset: Int) = if (offset == 0) 0 else offset + (offset - 1) / 4
            override fun transformedToOriginal(offset: Int) = offset - offset / 5
        },
    )
}
