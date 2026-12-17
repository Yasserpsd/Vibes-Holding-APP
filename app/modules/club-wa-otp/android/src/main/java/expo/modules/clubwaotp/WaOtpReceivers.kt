package expo.modules.clubwaotp

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log

/** M365-1, zero-tap: WhatsApp broadcasts the code the moment the message arrives; the member taps nothing. */
class WaOtpReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    WaOtpStore.accept(intent)
  }
}

/**
 * M365-1, one-tap: WhatsApp starts this when the member taps «Autofill» under the code message. It draws nothing:
 * it keeps the code, brings the app's own screen back to the front (the code step the member left) and ends.
 */
class WaOtpActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      WaOtpStore.accept(intent)
      // The launcher's own intent: an open app comes forward as it stands, a closed one starts.
      packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
      }
    } catch (error: Exception) {
      Log.w("ClubWaOtp", "the app could not be brought forward: ${error.javaClass.simpleName}")
    } finally {
      // Theme.NoDisplay: the activity must end before it would be shown.
      finish()
    }
  }
}

/**
 * Meta's debug signals (`com.whatsapp.otp.OTP_ERROR`): why a code message fell back to «copy code» — no handshake, an
 * expired one, a signature hash that is not in the template… Some reach the app only on an emulator. Logcat only.
 */
class WaOtpErrorReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (intent == null) return
    val key = intent.getStringExtra("error") ?: return
    Log.w("ClubWaOtp", "WhatsApp autofill signal: $key (${intent.getStringExtra("error_message") ?: ""})")
  }
}
