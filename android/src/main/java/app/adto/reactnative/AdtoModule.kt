package app.adto.reactnative

import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import app.adto.core.AdtoDevice
import app.adto.core.Pasteboard
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileNotFoundException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * The `Adto` Expo module (Android). Every device read lives in the
 * framework-free `app.adto.core` package, copied byte for byte from the
 * Flutter SDK (tool/sync_shared.sh); this class maps the module's functions
 * onto it and adds what the Flutter SDK takes from its own plugins (app and
 * device info, connectivity) and the SDK's state files. Every read resolves
 * null / false on failure: enrichment must never break install tracking.
 *
 * The blocking reads (store referrers, Meta's provider, the WebView UA) run
 * on the SDK's own daemon pool; the clipboard on the main thread.
 */
class AdtoModule : Module() {
  private val pool: ExecutorService by lazy { Executors.newCachedThreadPool(AdtoDevice.DaemonThreadFactory()) }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("Adto")

    OnDestroy { pool.shutdownNow() }

    AsyncFunction("getDeviceId") { _: Boolean -> AdtoDevice.deviceId(context) }
    AsyncFunction("getCarrierInfo") { AdtoDevice.carrierInfo(context) }
    AsyncFunction("getWebViewUserAgent") { promise: Promise -> inBackground(promise) { AdtoDevice.webViewUserAgent(context) } }
    AsyncFunction("getMetaReferrer") { fbAppId: String, promise: Promise ->
      inBackground(promise) { AdtoDevice.metaReferrer(context, fbAppId) }
    }
    AsyncFunction("getInstallReferrers") { timeoutMs: Double, stores: List<String>, promise: Promise ->
      inBackground(promise, fallback = emptyMap<String, Any>()) {
        AdtoDevice.installReferrers(context, pool, timeoutMs.toLong(), stores)
      }
    }
    AsyncFunction("getPackageInstallInfo") { AdtoDevice.packageInstallInfo(context) }
    AsyncFunction("getLaunchInfo") { AdtoDevice.launchInfo(appContext.currentActivity) }
    AsyncFunction("getDomainVerification") { AdtoDevice.domainVerification(context) }

    AsyncFunction("pasteboardHasUrl") { Pasteboard.hasUrl(context) }.runOnQueue(Queues.MAIN)
    AsyncFunction("readPasteboardUrl") { Pasteboard.readUrl(context) }.runOnQueue(Queues.MAIN)
    AsyncFunction("clearPasteboard") { Pasteboard.clear(context) }.runOnQueue(Queues.MAIN)
    AsyncFunction("pasteboardChangeCount") { Pasteboard.changeMarker(context) }.runOnQueue(Queues.MAIN)

    // iOS only.
    AsyncFunction("getInstallDates") { null as Map<String, Any>? }
    AsyncFunction("getAttributionToken") { null as String? }
    AsyncFunction("getUrlSchemes") { emptyList<String>() }

    AsyncFunction("getAppInfo") { appInfo() }
    AsyncFunction("getDeviceInfo") { deviceInfo() }
    AsyncFunction("getConnectivityType") { connectivityType() }

    AsyncFunction("readState") { name: String -> readState(name) }
    AsyncFunction("writeState") { name: String, contents: String -> writeState(name, contents) }
    AsyncFunction("deleteState") { name: String -> stateFile(name)?.delete() ?: false }

    Function("randomUUID") { UUID.randomUUID().toString() }
  }

  private fun inBackground(promise: Promise, fallback: Any? = null, read: () -> Any?) {
    try {
      pool.execute {
        val value = try { read() } catch (_: Throwable) { fallback }
        promise.resolve(value)
      }
    } catch (_: Throwable) {
      promise.resolve(fallback)
    }
  }

  // ---- state files: noBackupFilesDir/adto, never in a backup ----

  private fun stateFile(name: String): File? {
    if (!STATE_NAME.matches(name)) return null
    val dir = File(context.noBackupFilesDir, "adto")
    if (!dir.exists()) dir.mkdirs()
    return File(dir, name)
  }

  /** Null only when there is no such file. One that cannot be read throws:
   *  it may hold an opt-out. (`File.exists` is false for both.) */
  private fun readState(name: String): String? {
    val file = stateFile(name) ?: throw IllegalArgumentException(name)
    return try {
      file.readText()
    } catch (e: FileNotFoundException) {
      try {
        Os.stat(file.path)
      } catch (s: ErrnoException) {
        if (s.errno == OsConstants.ENOENT) return null
      }
      throw e
    }
  }

  /** Write to a sibling and rename, so a crash never leaves half a file. A
   *  rename that fails fails the write: writing over the file in place could
   *  cut it short, and lose the choice in it. */
  private fun writeState(name: String, contents: String): Boolean = try {
    val target = stateFile(name) ?: throw IllegalArgumentException(name)
    val tmp = File(target.parentFile, "$name.tmp")
    tmp.writeText(contents)
    tmp.renameTo(target) || run { tmp.delete(); false }
  } catch (_: Throwable) {
    false
  }

  // ---- what the Flutter SDK reads through package_info_plus,
  // ---- device_info_plus and connectivity_plus ----

  private fun appInfo(): Map<String, Any>? = try {
    val pm = context.packageManager
    val name = context.packageName
    val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      pm.getPackageInfo(name, PackageManager.PackageInfoFlags.of(signingFlag()))
    } else {
      @Suppress("DEPRECATION")
      pm.getPackageInfo(name, signingFlag().toInt())
    }
    val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    val out = mutableMapOf<String, Any>(
      "packageName" to name,
      "appName" to (info.applicationInfo?.loadLabel(pm)?.toString() ?: name),
      "buildNumber" to versionCode.toString(),
      "installTime" to info.firstInstallTime,
      "updateTime" to info.lastUpdateTime,
    )
    info.versionName?.let { out["version"] = it }
    (AdtoDevice.packageInstallInfo(context)?.get("installer") as? String)?.let { out["installerStore"] = it }
    signingSha256(info)?.let { out["buildSignature"] = it }
    out
  } catch (_: Throwable) {
    null
  }

  private fun signingFlag(): Long =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES.toLong()
    else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES.toLong()

  /** The signing certificate's SHA-256, as assetlinks.json writes it (AB:CD:…). */
  private fun signingSha256(info: android.content.pm.PackageInfo): String? = try {
    val cert = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.signingInfo?.let { if (it.hasMultipleSigners()) it.apkContentsSigners else it.signingCertificateHistory }?.firstOrNull()
    } else {
      @Suppress("DEPRECATION")
      info.signatures?.firstOrNull()
    }
    cert?.let { c -> MessageDigest.getInstance("SHA-256").digest(c.toByteArray()).joinToString(":") { "%02X".format(it) } }
  } catch (_: Throwable) {
    null
  }

  private fun deviceInfo(): Map<String, Any?> {
    val emulator = Build.FINGERPRINT.startsWith("generic") || Build.FINGERPRINT.startsWith("unknown") ||
      Build.MODEL.contains("google_sdk") || Build.MODEL.contains("Emulator") || Build.MODEL.contains("Android SDK built for") ||
      Build.HARDWARE.contains("goldfish") || Build.HARDWARE.contains("ranchu") || Build.PRODUCT.contains("sdk")
    val tablet = (context.resources.configuration.smallestScreenWidthDp != Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED) &&
      context.resources.configuration.smallestScreenWidthDp >= 600
    return mapOf(
      "model" to Build.MODEL?.trim()?.takeIf { it.isNotEmpty() },
      "manufacturer" to Build.MANUFACTURER?.trim()?.takeIf { it.isNotEmpty() },
      "kind" to if (tablet) "tablet" else "phone",
      "cpuType" to Build.SUPPORTED_ABIS.firstOrNull(),
      "osBuild" to Build.ID,
      "osVersion" to Build.VERSION.RELEASE,
      "isPhysicalDevice" to !emulator,
      // The first language of the app's configuration, as the Flutter SDK
      // reads it: the app's own language setting, when one is chosen.
      "locale" to (appContext.currentActivity ?: context).resources.configuration.locales[0]?.toLanguageTag(),
    )
  }

  /** 'cellular' | 'wifi' | 'ethernet' | 'vpn' | 'bluetooth' | 'none'; null when unknown. */
  private fun connectivityType(): String? = try {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
    when {
      cm == null -> null
      caps == null -> "none"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_BLUETOOTH) -> "bluetooth"
      else -> null
    }
  } catch (_: Throwable) {
    null
  }

  private companion object {
    /** The SDK's own files only: `.adto_<name>.json` / `.jsonl`. */
    val STATE_NAME = Regex("^\\.adto_[a-z_]+\\.jsonl?$")
  }
}
