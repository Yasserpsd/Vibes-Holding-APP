package expo.modules.clubwaotp

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import com.whatsapp.otp.android.sdk.WhatsAppOtpHandler
import com.whatsapp.otp.android.sdk.WhatsAppOtpIncomingIntentHandler
import java.util.concurrent.CopyOnWriteArraySet

/**
 * M365-1: the live handshake with WhatsApp and the code it hands back.
 *
 * Meta's order of operations: the app tells WhatsApp «a code is coming» (the handshake, a broadcast that carries a
 * random request id), THEN the server sends the Authentication template. WhatsApp answers with the code and the same
 * request id — by a broadcast (zero-tap) or by starting [WaOtpActivity] when the member taps «Autofill» (one-tap).
 *
 * Everything lives in memory only: a code is worth nothing after the process dies (the step it belongs to lives in
 * the JS screen), and nothing of it is ever written to disk or to the log.
 */
internal object WaOtpStore {
  private const val TAG = "ClubWaOtp"

  /** Meta's own window: WhatsApp honours a handshake for ten minutes (the template's code lifetime). */
  private const val WINDOW_MS = 10 * 60_000L

  private val lock = Any()
  private var handshakeId: String? = null
  private var handshakeAt = 0L
  private var pendingCode: String? = null
  private var codeAt = 0L
  private val listeners = CopyOnWriteArraySet<() -> Unit>()

  fun addListener(listener: () -> Unit) {
    listeners.add(listener)
  }

  fun removeListener(listener: () -> Unit) {
    listeners.remove(listener)
  }

  /**
   * Tells WhatsApp and WhatsApp Business that a code is about to be asked for. False = neither is installed (or
   * neither can take the handshake): the caller then asks for the code the old way, with nothing said to the server.
   * A new handshake forgets the last one's code: that code belongs to a step the server has already replaced.
   */
  fun handshake(context: Context): Boolean {
    val handler = WhatsAppOtpHandler()
    if (!handler.isWhatsAppOtpHandshakeSupported(context)) return false
    val id = handler.sendOtpIntentToWhatsApp(context).toString()
    synchronized(lock) {
      handshakeId = id
      handshakeAt = SystemClock.elapsedRealtime()
      pendingCode = null
    }
    return true
  }

  /** An `OTP_RETRIEVED` intent. The code is kept only when it carries the request id of the live handshake. */
  fun accept(intent: Intent?) {
    if (intent == null) return
    val expected = synchronized(lock) {
      if (SystemClock.elapsedRealtime() - handshakeAt > WINDOW_MS) null else handshakeId
    } ?: return
    WhatsAppOtpIncomingIntentHandler().processOtpCode(
      intent,
      expected,
      { code ->
        synchronized(lock) {
          // One code per handshake: a second delivery of the same message changes nothing.
          handshakeId = null
          pendingCode = code
          codeAt = SystemClock.elapsedRealtime()
        }
        for (listener in listeners) listener()
      },
      // Never the code or the id: only which check failed.
      { error, _ -> Log.w(TAG, "a code from WhatsApp was refused: $error") }
    )
  }

  /** The waiting code, once. Null = none, or it is older than the ten minutes it lives. */
  fun takeCode(): String? = synchronized(lock) {
    val code = pendingCode
    pendingCode = null
    if (code != null && SystemClock.elapsedRealtime() - codeAt <= WINDOW_MS) code else null
  }

  fun clear() = synchronized(lock) {
    handshakeId = null
    pendingCode = null
  }
}
