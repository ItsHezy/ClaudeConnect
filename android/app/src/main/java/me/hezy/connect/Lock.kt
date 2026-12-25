package me.hezy.connect

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withResumed

/** Keeps the app shut until its owner has shown a finger, a face or the PIN. */
object Lock {
    var shut by mutableStateOf(true)
        private set
    private var leftAt = 0L

    /** Without a screen lock on the phone there is nothing to ask for. */
    fun possible(context: Context) = context.getSystemService(KeyguardManager::class.java).isDeviceSecure

    fun left() {
        if (!shut) leftAt = SystemClock.elapsedRealtime()
    }

    fun back(options: Options) {
        if (options.lock && !shut && leftAt > 0 && SystemClock.elapsedRealtime() - leftAt >= options.lockAfter * 60_000L) shut = true
        leftAt = 0
    }

    fun open() {
        shut = false
    }
}

/** Asks for fingerprint, face or PIN. The second function runs only when that went well. */
@Composable
fun rememberProof(): (String, () -> Unit) -> Unit {
    val context = LocalContext.current
    var then by remember { mutableStateOf<(() -> Unit)?>(null) }
    val keyguard = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode == Activity.RESULT_OK) then?.invoke()
        then = null
    }
    return remember(context) {
        { title, onProof ->
            if (Build.VERSION.SDK_INT >= 30) {
                BiometricPrompt.Builder(context).setTitle(title)
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
                    .authenticate(CancellationSignal(), context.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onProof()
                    })
            } else {
                @Suppress("DEPRECATION")
                val ask = context.getSystemService(KeyguardManager::class.java).createConfirmDeviceCredentialIntent(title, null)
                if (ask != null) {
                    then = onProof
                    keyguard.launch(ask)
                }
            }
        }
    }
}

@Composable
fun LockScreen() {
    val prove = rememberProof()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // Asks by itself when the app comes to the front. Where that opens another screen, only once, or it would never end.
    var visits by remember { mutableIntStateOf(0) }
    LifecycleStartEffect(Unit) {
        if (visits == 0 || Build.VERSION.SDK_INT >= 30) visits++
        onStopOrDispose {}
    }
    LaunchedEffect(visits) { if (visits > 0) lifecycle.withResumed { prove("Claude Connect entsperren", Lock::open) } }
    Column(Modifier.fillMaxSize().background(Pocket.Back).systemBarsPadding().padding(32.dp), Arrangement.Center, Alignment.CenterHorizontally) {
        Icon(painterResource(R.drawable.ic_clawd), null, Modifier.size(width = 84.dp, height = 54.dp), tint = Color.Unspecified)
        Text("Claude Connect ist gesperrt", Modifier.padding(top = 18.dp, bottom = 24.dp), fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        Button({ prove("Claude Connect entsperren", Lock::open) }, Modifier.heightIn(min = 48.dp), shape = RoundedCornerShape(14.dp)) { Text("Entsperren", fontSize = 15.5.sp) }
    }
}
