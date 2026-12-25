package me.hezy.connect

import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Puts two pieces of what was said together, without doubling or missing the space between them. */
fun joinWords(a: String, b: String) = if (a.isEmpty() || b.isEmpty() || a.last().isWhitespace() || b.first().isWhitespace() || b.first() in ".,!?;:") a + b else "$a $b"

/**
 * Writes down what the user says, with the speech recognition of the phone. Claude's own is closed to other apps.
 *
 * The recognition of Android ends at every pause. This one goes on until the user stops it, or says nothing for a minute.
 * [onWords] gets everything said since [start]: what is settled, and the words that may still change.
 */
class Dictation(private val context: Context, private val onWords: (settled: String, open: String) -> Unit, private val onProblem: (String) -> Unit) : RecognitionListener {
    var on by mutableStateOf(false)
        private set

    /** It hears the user. Getting there can take a moment. */
    var ready by mutableStateOf(false)
        private set

    /** How loud it is, from 0 to 1. */
    var level by mutableFloatStateOf(0f)
        private set

    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var voices = emptyList<Voice>()
    private var voice = 0
    private var turn = 0
    private var unknown = false
    private var offering = false
    private var language = ""
    private var settled = ""
    private var open = ""
    private var stopping = false
    private var startedAt = 0L
    private var heardAt = 0L
    private var roundAt = 0L
    private var failures = 0

    /** One long recording instead of one per sentence. Not every phone can. */
    private var long = Build.VERSION.SDK_INT >= 33

    fun start(language: String) {
        if (on) return
        if (!SpeechRecognizer.isRecognitionAvailable(context)) return onProblem("Dein Handy hat keine Spracherkennung")
        settled = ""
        open = ""
        stopping = false
        startedAt = SystemClock.elapsedRealtime()
        heardAt = startedAt
        on = true
        listenIn(language)
    }

    /** Goes on in another language. What is written so far stays. */
    fun switch(language: String) {
        if (!on || stopping) return
        heard("", true)
        heardAt = SystemClock.elapsedRealtime()
        listenIn(language)
    }

    private fun listenIn(language: String) {
        close()
        this.language = language
        unknown = false
        val now = ++turn
        Voices.look(context, language) { pack ->
            if (!on || turn != now) return@look
            val begin = {
                offering = false
                voices = Voices.of(context, language).let { all -> all.filter { "${it.name} $language" !in deaf || (it.name == Voices.OWN && pack == Pack.Ready) }.ifEmpty { all } }
                use(0)
            }
            // Android puts a question in front of the app, which ends the dictation. If it does not, go on with what there is.
            offering = pack == Pack.Missing && Voices.offer(context, language)
            if (offering) main.postDelayed(begin, 2500) else begin()
        }
    }

    private fun use(index: Int) {
        close()
        voice = index
        failures = 0
        long = Build.VERSION.SDK_INT >= 33
        recognizer = voices[index].open().also { it.setRecognitionListener(this) }
        main.postDelayed(::watch, 5000)
        listen()
    }

    /** A long recording has no pauses in which [again] could look at the clock. */
    private fun watch() {
        val now = SystemClock.elapsedRealtime()
        if (now - heardAt > SILENCE || now - startedAt > LONGEST) stop() else main.postDelayed(::watch, 5000)
    }

    private fun close() {
        main.removeCallbacksAndMessages(null)
        recognizer?.run {
            setRecognitionListener(null)
            cancel()
            destroy()
        }
        recognizer = null
        ready = false
        level = 0f
    }

    /** Ends the recording. The last words may still come in for a moment. */
    fun stop() {
        if (!on || stopping) return
        val running = recognizer ?: return end()
        stopping = true
        level = 0f
        running.stopListening()
        main.postDelayed(::end, 2500)
    }

    /** Something is in front of the app now. It never listens then. */
    fun covered() {
        if (offering) Voices.seen(context, language)
        end()
    }

    /** Ends at once. What is written so far stays. */
    fun end() {
        if (!on) return
        heard("", true)
        on = false
        offering = false
        close()
    }

    private fun listen() {
        roundAt = SystemClock.elapsedRealtime()
        recognizer?.startListening(
            Voices.ask(language).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true).putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1).apply {
                // Full stops and capitals.
                if (Build.VERSION.SDK_INT >= 33) putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
                if (long) {
                    putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, SILENCE)
                }
            },
        )
    }

    /** A round is over. */
    private fun again() {
        val now = SystemClock.elapsedRealtime()
        if (stopping || now - heardAt > SILENCE || now - startedAt > LONGEST) return end()
        main.postDelayed({ if (on && !stopping) listen() else if (on) end() }, 60)
    }

    private fun words(from: Bundle?) = from?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()

    private fun heard(text: String, done: Boolean) {
        if (!on) return
        if (text.isNotEmpty()) {
            heardAt = SystemClock.elapsedRealtime()
            failures = 0
        }
        if (done) {
            // Some phones end a round without repeating the words they already showed.
            settled = joinWords(settled, text.ifEmpty { open })
            open = ""
        } else if (text.isNotEmpty()) open = text
        if (settled.isNotEmpty() || open.isNotEmpty()) onWords(settled, open)
    }

    override fun onPartialResults(partialResults: Bundle?) = heard(words(partialResults), false)

    override fun onSegmentResults(segmentResults: Bundle) = heard(words(segmentResults), true)

    override fun onEndOfSegmentedSession() {
        heard("", true)
        again()
    }

    override fun onResults(results: Bundle?) {
        heard(words(results), true)
        again()
    }

    override fun onError(error: Int) {
        if (!on) return
        heard("", true)
        if (stopping) return end()
        // Nothing said is no problem. Unless it comes back at once, then the recognition does not work.
        val quick = SystemClock.elapsedRealtime() - roundAt < 700
        val silent = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
        if (silent && !quick) return again()
        val foreign = error == ERROR_LANGUAGE || error == ERROR_LANGUAGE_MISSING
        if (foreign) {
            unknown = true
            deaf += "${voices[voice].name} $language"
            if (voices[voice].name == Voices.OWN) Voices.gone(context, language)
        }
        if (long && quick && !foreign) {
            long = false
            return again()
        }
        val passing = silent || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || error == SpeechRecognizer.ERROR_CLIENT || error == ERROR_SERVER_GONE
        if (passing && ++failures < 4) {
            main.postDelayed({ if (on) again() }, 250L * failures)
            return
        }
        // Another one may be able to do it.
        if (voice < voices.lastIndex) return use(voice + 1)
        end()
        onProblem(
            when {
                unknown -> "Deinem Handy fehlt das Sprachpaket. Du findest es in den Einstellungen."
                error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Die Spracherkennung braucht gerade Internet"
                error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Die Spracherkennung darf dein Mikrofon nicht benutzen"
                else -> "Die Spracherkennung hat abgebrochen"
            },
        )
    }

    override fun onRmsChanged(rmsdB: Float) {
        if (on && !stopping) level = ((rmsdB + 2) / 12).coerceIn(0f, 1f)
    }

    override fun onReadyForSpeech(params: Bundle?) {
        ready = true
    }

    override fun onBeginningOfSpeech() = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit

    private companion object {
        /** Which recognition turned down which language, since the app was started. */
        val deaf = mutableSetOf<String>()

        const val SILENCE = 60_000
        const val LONGEST = 600_000

        // Named in SpeechRecognizer only since Android 12.
        const val ERROR_SERVER_GONE = 11
        const val ERROR_LANGUAGE = 12
        const val ERROR_LANGUAGE_MISSING = 13
    }
}
