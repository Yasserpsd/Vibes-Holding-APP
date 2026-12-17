package expo.modules.clubwaotp

import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest

/**
 * M365-1 (Android only): the WhatsApp sign-in code fills itself.
 *
 * JS (`src/lib/waAutofill.ts`) calls `handshake()` right before it asks the server for a code, and reads the code
 * with `takeCode()` when `onCode` fires (or when the app comes back to the front). iOS has no such module: the code
 * screen keeps «copy code» there, and so does an older Android binary that an OTA bundle lands on.
 */
class ClubWaOtpModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  // The event carries no code: JS takes it with `takeCode()`, so it is consumed exactly once.
  private val onCode: () -> Unit = { sendEvent("onCode") }

  override fun definition() = ModuleDefinition {
    Name("ClubWaOtp")

    Events("onCode")

    OnCreate {
      WaOtpStore.addListener(onCode)
    }

    OnDestroy {
      WaOtpStore.removeListener(onCode)
    }

    // True = WhatsApp was told a code is coming; false = no WhatsApp on this phone to tell.
    Function("handshake") {
      WaOtpStore.handshake(context.applicationContext)
    }

    Function("takeCode") {
      WaOtpStore.takeCode()
    }

    Function("clear") {
      WaOtpStore.clear()
    }

    // The 11-character hashes of the keys this install is signed with (what the template's `supported_apps` lists).
    Function("signatureHashes") {
      signatureHashes(context)
    }
  }

  /**
   * Google's «app hash string» (the SMS Retriever one, which Meta's template asks for): the first 11 characters of
   * Base64(SHA-256("<package> <signing certificate as lowercase hex>")). The current signer comes first; a rotated
   * key (Play's key upgrade) adds the older certificates of its lineage, since WhatsApp may read either.
   */
  private fun signatureHashes(context: Context): List<String> {
    val name = context.packageName
    val manager = context.packageManager
    val signatures: List<Signature> = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val info = manager.getPackageInfo(name, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
        if (info == null) emptyList() else (info.apkContentsSigners?.toList() ?: emptyList()) + (info.signingCertificateHistory?.toList() ?: emptyList())
      } else {
        manager.getPackageInfo(name, PackageManager.GET_SIGNATURES).signatures?.toList() ?: emptyList()
      }
    } catch (error: Exception) {
      emptyList()
    }
    return signatures.mapNotNull { signature ->
      try {
        val digest = MessageDigest.getInstance("SHA-256").digest("$name ${signature.toCharsString()}".toByteArray(Charsets.UTF_8))
        Base64.encodeToString(digest.copyOfRange(0, 9), Base64.NO_PADDING or Base64.NO_WRAP).substring(0, 11)
      } catch (error: Exception) {
        null
      }
    }.distinct()
  }
}
