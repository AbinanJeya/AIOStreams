package io.github.viren070.aiostreams

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.SystemClock
import io.github.viren070.aiostreams.logs.AppLog

/**
 * Fork: installs an update the [Updater] staged once the app is out of sight,
 * as Android closes the app for it. A phone waits a while first, for whoever
 * only looks something up in another app; the app may be gone by then.
 */
class UpdateWhenLeft : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val version = intent.getStringExtra(VERSION) ?: return
        when (intent.action) {
            INSTALL -> if (!Downloads.busy) install(context, intent.getIntExtra(SESSION, 0), version)
            DONE -> {
                // Asking the user counts as a failure, as nobody is there to answer.
                val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                if (status != PackageInstaller.STATUS_SUCCESS) {
                    refuse(context, version, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status")
                }
            }
        }
    }

    companion object {
        private const val TAG = "updates"
        private const val INSTALL = "io.github.viren070.aiostreams.INSTALL_WHEN_LEFT"
        private const val DONE = "io.github.viren070.aiostreams.INSTALLED_WHEN_LEFT"
        private const val SESSION = "session"
        private const val VERSION = "version"
        private const val REFUSED = "refused"
        private const val WAIT_MS = 5 * 60 * 1000L

        fun install(context: Context, session: Int, version: String) {
            AppLog.i(TAG, "installing version $version out of sight")
            try {
                val done = PendingIntent.getBroadcast(
                    context, session, Intent(DONE, null, context, UpdateWhenLeft::class.java).putExtra(VERSION, version),
                    PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                context.packageManager.packageInstaller.openSession(session).use { it.commit(done.intentSender) }
            } catch (e: Exception) {
                refuse(context, version, e.message ?: e.javaClass.simpleName)
            }
        }

        fun installLater(context: Context, session: Int, version: String) {
            val intent = whenLeft(context).putExtra(SESSION, session).putExtra(VERSION, version)
            val alarm = PendingIntent.getBroadcast(
                context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            context.getSystemService(AlarmManager::class.java)
                .setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + WAIT_MS, alarm)
        }

        fun cancel(context: Context) {
            val alarm = PendingIntent.getBroadcast(
                context, 0, whenLeft(context), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE,
            ) ?: return
            context.getSystemService(AlarmManager::class.java).cancel(alarm)
            alarm.cancel()
        }

        /** Whether that version would not install without asking, so the page has to. */
        fun refused(context: Context, version: String) = saved(context).getString(REFUSED, null) == version

        private fun refuse(context: Context, version: String, reason: String) {
            AppLog.w(TAG, "could not install out of sight: $reason")
            saved(context).edit().putString(REFUSED, version).apply()
        }

        private fun whenLeft(context: Context) = Intent(INSTALL, null, context, UpdateWhenLeft::class.java)

        private fun saved(context: Context) = context.getSharedPreferences("updater", Context.MODE_PRIVATE)
    }
}
