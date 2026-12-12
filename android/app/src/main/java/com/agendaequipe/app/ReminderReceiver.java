package com.agendaequipe.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * Alertes programmées par BackgroundSync, et remise en place des alertes après un redémarrage
 * du téléphone ou une mise à jour de l'appli (les alarmes Android sont alors effacées).
 */
public class ReminderReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        final String action = intent == null ? null : intent.getAction();
        if (action == null) return;
        final Context c = context.getApplicationContext();
        final String id = intent.getStringExtra("id"), key = intent.getStringExtra("key");
        final PendingResult pr = goAsync();
        new Thread(() -> {
            try {
                if (BackgroundSync.ACTION_RAPPEL.equals(action)) {
                    BackgroundSync.onAlarm(c, id, key);
                } else if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
                    BackgroundSync.replan(c);
                }
            } catch (Throwable t) {
                Log.w(BackgroundSync.TAG, "échec de l'alerte", t);
            } finally {
                pr.finish();
            }
        }, "agenda-rappel").start();
    }
}
