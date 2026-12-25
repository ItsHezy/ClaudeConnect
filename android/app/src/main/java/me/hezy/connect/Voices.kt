package me.hezy.connect

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.ModelDownloadListener
import android.speech.RecognitionService
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.widget.Toast
import androidx.compose.runtime.mutableStateMapOf

/** Whether the phone has the package for a language. [Unknown]: it does not say, or has no recognition of its own. */
enum class Pack { Unknown, Missing, Loading, Ready }

/** One of the speech recognitions of the phone. */
class Voice(val name: String, val open: () -> SpeechRecognizer)

/**
 * A phone has several speech recognitions, and each knows other languages. The one that works on the phone itself writes best, with full stops,
 * but turns down every language whose package was never loaded. Those of Google also ask the internet. The one set as standard may be any of them.
 */
object Voices {
    /** The one that works on the phone itself. */
    const val OWN = "own"

    val packs = mutableStateMapOf<String, Pack>()
    private val main = Handler(Looper.getMainLooper())

    private fun ownOne(context: Context) = Build.VERSION.SDK_INT >= 33 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    fun ask(language: String): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)

    /** All that may understand [language], the best first. */
    fun of(context: Context, language: String): List<Voice> {
        val own = Voice(OWN) { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }
        val found = context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0).map { it.serviceInfo }
        val google = listOf("com.google.android.tts", "com.google.android.googlequicksearchbox").mapNotNull { name -> found.find { it.packageName == name } }
            .map { Voice(it.packageName) { SpeechRecognizer.createSpeechRecognizer(context, ComponentName(it.packageName, it.name)) } }
        val standard = Voice("standard") { SpeechRecognizer.createSpeechRecognizer(context) }
        return when {
            !ownOne(context) -> google + standard
            packs[language] == Pack.Ready -> listOf(own) + google + standard
            else -> google + standard + own
        }
    }

    private fun notes(context: Context) = context.getSharedPreferences("voices", Context.MODE_PRIVATE)

    private fun set(context: Context, language: String, pack: Pack) {
        packs[language] = pack
        notes(context).edit().putBoolean("ready $language", pack == Pack.Ready).apply()
    }

    /** The phone turned [language] down, although its package seemed to be there. */
    fun gone(context: Context, language: String) = set(context, language, Pack.Missing)

    /** Finds out whether the package for [language] is there. [onDone] hears within a second. A phone that takes longer is known the next time. */
    fun look(context: Context, language: String, onDone: (Pack) -> Unit = {}) {
        if (Build.VERSION.SDK_INT < 33 || !ownOne(context)) return onDone(Pack.Unknown)
        if (packs[language] == null && notes(context).getBoolean("ready $language", false)) packs[language] = Pack.Ready
        if (packs[language] == Pack.Ready) return onDone(Pack.Ready)
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        var over = false
        var told = false
        fun tell() {
            if (told) return
            told = true
            onDone(packs[language] ?: Pack.Unknown)
        }
        fun done(pack: Pack) {
            if (over) return
            over = true
            recognizer.destroy()
            // A download that runs still counts as missing for the phone.
            if (pack != Pack.Unknown && !(pack == Pack.Missing && packs[language] == Pack.Loading)) set(context, language, pack)
            tell()
        }
        main.postDelayed(::tell, 1000)
        main.postDelayed({ done(Pack.Unknown) }, 15_000)
        runCatching {
            recognizer.checkRecognitionSupport(ask(language), context.mainExecutor, object : RecognitionSupportCallback {
                override fun onSupportResult(support: RecognitionSupport) = done(
                    when (language) {
                        in support.installedOnDeviceLanguages -> Pack.Ready
                        in support.pendingOnDeviceLanguages -> Pack.Loading
                        in support.supportedOnDeviceLanguages -> Pack.Missing
                        else -> Pack.Unknown
                    },
                )

                override fun onError(error: Int) = done(Pack.Unknown)
            })
        }.onFailure { done(Pack.Unknown) }
    }

    /** Android asks the user whether to load the package, and says how big it is. */
    fun load(context: Context, language: String) {
        if (Build.VERSION.SDK_INT < 33 || !ownOne(context)) return
        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        if (Build.VERSION.SDK_INT < 34) {
            recognizer.triggerModelDownload(ask(language))
            return
        }
        fun over(pack: Pack) {
            set(context, language, pack)
            main.post { recognizer.destroy() }
        }
        runCatching {
            recognizer.triggerModelDownload(ask(language), context.mainExecutor, object : ModelDownloadListener {
                override fun onProgress(completedPercent: Int) = packs.set(language, Pack.Loading)
                override fun onScheduled() = packs.set(language, Pack.Loading)
                override fun onError(error: Int) = over(Pack.Missing)
                override fun onSuccess() {
                    over(Pack.Ready)
                    Toast.makeText(context, "Sprachpaket geladen. Du kannst jetzt diktieren.", Toast.LENGTH_LONG).show()
                }
            })
        }.onFailure { over(Pack.Missing) }
    }

    /** Offers the package for [language] by itself until the user has seen the question once. Some phones never show it, so it gives up after a few times. */
    fun offer(context: Context, language: String): Boolean {
        val tries = notes(context).getInt("offers $language", 0)
        if (tries >= OFFERS) return false
        notes(context).edit().putInt("offers $language", tries + 1).apply()
        load(context, language)
        return true
    }

    /** The user has seen the question about the package. From now on it is only in the settings. */
    fun seen(context: Context, language: String) = notes(context).edit().putInt("offers $language", OFFERS).apply()

    private const val OFFERS = 3
}
