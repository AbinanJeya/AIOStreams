package io.github.viren070.aiostreams

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import io.github.viren070.aiostreams.logs.AppLog
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import org.tukaani.xz.XZInputStream

/**
 * Updates from the release feeds, as the desktop app's: each channel's newest
 * build sits on one release that every build replaces, with an `update.json`
 * naming the APK for each kind of processor. Installing asks the user.
 *
 * Fork: unless the user turned that off, an update installs by itself once the
 * app is out of sight, as Android closes the app for it. Android 12 is the
 * first to allow it, once this app may install apps.
 */
class Updater(
    private val activity: ComponentActivity,
    private val beforeInstall: (then: () -> Unit) -> Unit,
    private val send: (JsonObject) -> Unit,
) {
    private val worker = Executors.newSingleThreadExecutor { Thread(it, "updates") }
    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient()
    private val folder = File(activity.cacheDir, "updates")
    private val installed = if ("-nightly" in BuildConfig.VERSION_NAME) "nightly" else "stable"
    private var channel = installed
    private var ready: Ready? = null
    /** Waiting on the user to let this app install apps. */
    private var installing = false
    /** Fork: installs updates without asking, where Android lets it. */
    private var automatic = true
    /** The session holding the whole update, which only has to be committed. */
    @Volatile
    private var staged: Int? = null
    /** Committed out of sight, where Android can't ask anything. */
    private var unseen = false
    @Volatile
    private var checkedAt = SystemClock.elapsedRealtime()
    private val installer = activity.packageManager.packageInstaller
    private val saved = activity.getSharedPreferences("updater", Context.MODE_PRIVATE)

    private class Ready(val file: File, val version: String)

    private val recheck = object : Runnable {
        override fun run() {
            check(null)
            main.postDelayed(this, RECHECK_MS)
        }
    }

    private val results = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION ->
                    if (unseen) refused("Android wants to ask first") else IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
                        ?.let { activity.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                // Android ends the app to replace it.
                PackageInstaller.STATUS_SUCCESS -> {}
                else -> {
                    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"
                    if (unseen) return refused(message)
                    AppLog.w(TAG, "install failed: $message")
                    worker.execute {
                        report("error", ready?.version, activity.getString(R.string.update_install_failed, message))
                    }
                }
            }
        }
    }

    init {
        ContextCompat.registerReceiver(
            activity, results, IntentFilter(INSTALLED), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        worker.execute {
            folder.deleteRecursively()
            // Left by a run that ended before it installed them.
            for (session in installer.mySessions) runCatching { installer.abandonSession(session.sessionId) }
        }
        main.postDelayed(recheck, RECHECK_MS)
    }

    /** False for a message that isn't about updates. */
    fun handle(type: String, message: JsonObject): Boolean {
        when (type) {
            "update-check" -> check(
                message["channel"]?.jsonPrimitive?.contentOrNull,
                message["automatic"]?.jsonPrimitive?.booleanOrNull,
            )
            "update-apply" -> beforeInstall { worker.execute { apply() } }
            else -> return false
        }
        return true
    }

    fun onResume() {
        if (installing && canInstall()) {
            installing = false
            worker.execute { apply() }
        } else if (SystemClock.elapsedRealtime() - checkedAt > RECHECK_MS) {
            // The timer stands still while a TV sleeps.
            check(null)
        }
    }

    /** Installs what is ready, now that the app is out of sight and has nothing left to do. */
    fun onIdle() {
        val id = staged ?: return
        staged = null
        unseen = true
        AppLog.i(TAG, "installing version ${ready?.version} out of sight")
        try {
            commit(id)
        } catch (e: Exception) {
            refused(e.message ?: e.javaClass.simpleName)
        }
    }

    /** An update that didn't install by itself is offered as any other. */
    private fun refused(reason: String) {
        unseen = false
        AppLog.w(TAG, "could not install out of sight: $reason")
        worker.execute {
            val update = ready ?: return@execute
            saved.edit().putString(REFUSED, update.version).apply()
            offer(update)
        }
    }

    fun release() {
        main.removeCallbacks(recheck)
        activity.unregisterReceiver(results)
        worker.shutdownNow()
    }

    /** `requested` null keeps the channel this copy came from. */
    private fun check(requested: String?, automatic: Boolean? = null) = worker.execute {
        checkedAt = SystemClock.elapsedRealtime()
        if (automatic != null) this.automatic = automatic
        // A build the release workflow didn't sign can't take its updates.
        if (BuildConfig.DEBUG) return@execute report("off")
        if (requested != null && requested != channel) {
            channel = requested
            ready = null
            unstage()
        }
        ready?.let { return@execute offer(it) }
        report("checking")
        try {
            val feed = "${BuildConfig.UPDATE_FEED}/${if (channel == "nightly") "android-nightly" else "android"}"
            val update = Json.parseToJsonElement(fetch("$feed/update.json").use { it.body.string() }).jsonObject
            val version = update["version"]!!.jsonPrimitive.content
            // Android installs nothing older, so leaving nightlies waits for the next release.
            if (update["versionCode"]!!.jsonPrimitive.long <= BuildConfig.VERSION_CODE) return@execute report("current")
            val apks = update["apks"]!!.jsonObject
            val abi = Build.SUPPORTED_ABIS.firstOrNull { it in apks }
                ?: return@execute report("error", error = activity.getString(R.string.update_no_build))
            val apk = apks[abi]!!.jsonObject.let { it["packed"]?.jsonObject ?: it }
            val name = apk["name"]!!.jsonPrimitive.content
            report("downloading", version)
            val file = File(folder.apply { mkdirs() }, name.removeSuffix(XZ))
            fetch("$feed/$name").use { response ->
                val body = response.body.byteStream()
                val bytes = if (name.endsWith(XZ)) XZInputStream(body, MAX_UNPACK_KB) else body
                file.outputStream().use { bytes.copyTo(it) }
            }
            if (sha256(file) != apk["sha256"]!!.jsonPrimitive.content) {
                file.delete()
                return@execute report("error", error = activity.getString(R.string.update_damaged))
            }
            offer(Ready(file, version).also { ready = it })
        } catch (e: Exception) {
            AppLog.w(TAG, "update check", e)
            report("error", error = e.message ?: e.javaClass.simpleName)
        }
    }

    /** Tells the page of an update, which asks the user unless it installs by itself. */
    private fun offer(update: Ready) {
        val alone = automatic && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canInstall() &&
            saved.getString(REFUSED, null) != update.version
        if (!alone) {
            unstage()
        } else if (staged == null) {
            try {
                staged = stage(update)
            } catch (e: Exception) {
                AppLog.w(TAG, "staging", e)
            }
        }
        AppLog.i(TAG, "version ${update.version} is ready, installs by itself=${staged != null}")
        report("ready", update.version, automatic = staged != null)
    }

    private fun unstage() {
        staged?.let { id -> runCatching { installer.abandonSession(id) } }
        staged = null
    }

    /** Before Android 8 one setting allows every source, and the installer asks for it itself. */
    private fun canInstall() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

    private fun apply() {
        val update = ready ?: return
        if (!canInstall()) {
            installing = true
            activity.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")),
            )
            return
        }
        try {
            val id = staged ?: stage(update)
            staged = null
            unseen = false
            UpdatedReceiver.expect(activity, update.version)
            commit(id)
        } catch (e: Exception) {
            AppLog.w(TAG, "install", e)
            report("error", update.version, activity.getString(R.string.update_install_failed, e.message))
        }
    }

    /** Copies the update to Android, to install with [commit]. */
    private fun stage(update: Ready): Int {
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(activity.packageName)
            // The default, internal storage only, refuses to update an app on an SD card used as internal storage.
            setInstallLocation(PackageInfo.INSTALL_LOCATION_AUTO)
            // Once this app installed itself, Android lets it update without asking.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("update.apk", 0, update.file.length()).use { out ->
                    update.file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        }
        return id
    }

    private fun commit(id: Int) = installer.openSession(id).use { session ->
        val done = PendingIntent.getBroadcast(
            activity, id, Intent(INSTALLED).setPackage(activity.packageName),
            PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        session.commit(done.intentSender)
    }

    private fun fetch(url: String) = client.newCall(Request.Builder().url(url).build()).execute().also {
        if (!it.isSuccessful) {
            it.close()
            error(activity.getString(R.string.update_feed_answered, it.code))
        }
    }

    private fun report(state: String, version: String? = null, error: String? = null, automatic: Boolean = false) {
        val message = buildJsonObject {
            put("type", "update-state")
            put("state", state)
            put("channel", channel)
            put("version", version)
            put("error", error)
            put("automatic", automatic)
        }
        main.post { send(message) }
    }

    private companion object {
        const val TAG = "updates"
        const val INSTALLED = "io.github.viren070.aiostreams.UPDATE_INSTALLED"
        const val RECHECK_MS = 6 * 60 * 60 * 1000L
        /** The version Android would not install without asking. */
        const val REFUSED = "refused"
        const val XZ = ".xz"
        const val MAX_UNPACK_KB = 32 * 1024

        fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    digest.update(buffer, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
