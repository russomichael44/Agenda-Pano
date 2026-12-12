package com.agendaequipe.app;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.CalendarContract;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Petites fonctions natives de l'agenda :
 * - ouvrir le calendrier du téléphone avec une tâche pré-remplie ;
 * - ouvrir les réglages de notifications de l'appli, ou ceux du canal des rappels
 *   (là où se trouve l'option « Afficher en pop-up / en haut de l'écran ») ;
 * - mettre en marche ou arrêter la vérification de la base en arrière-plan (BackgroundSync).
 */
@CapacitorPlugin(name = "AgendaNative")
public class AgendaNativePlugin extends Plugin {

    @PluginMethod
    public void addToCalendar(PluginCall call) {
        long begin = call.getData().optLong("begin", -1);
        long end = call.getData().optLong("end", -1);
        if (begin < 0 || end < 0) {
            call.reject("Date manquante", "bad_args");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_INSERT)
                .setData(CalendarContract.Events.CONTENT_URI)
                .putExtra(CalendarContract.Events.TITLE, call.getString("title", ""))
                .putExtra(CalendarContract.Events.DESCRIPTION, call.getString("description", ""))
                .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, begin)
                .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end)
                .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, Boolean.TRUE.equals(call.getBoolean("allDay", false)))
                .putExtra(CalendarContract.Events.HAS_ALARM, 1);
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Aucune application de calendrier", "no_calendar");
        }
    }

    /** Vérification de la base en arrière-plan (alertes des tâches ajoutées ailleurs, appli fermée). */
    @PluginMethod
    public void backgroundSync(PluginCall call) {
        Context c = getContext().getApplicationContext();
        if (Boolean.TRUE.equals(call.getBoolean("on", false))) BackgroundSync.enable(c);
        else BackgroundSync.disable(c);
        call.resolve();
    }

    /** L'appli à l'écran affiche elle-même les alertes en retard (le service ne les double pas). */
    @Override
    public void load() {
        BackgroundSync.appVisible = true;
    }

    @Override
    protected void handleOnResume() {
        BackgroundSync.appVisible = true;
    }

    @Override
    protected void handleOnPause() {
        BackgroundSync.appVisible = false;
    }

    @Override
    protected void handleOnDestroy() {
        BackgroundSync.appVisible = false;
    }

    /** L'appli est-elle exemptée de l'optimisation de batterie (travail en arrière-plan non bridé) ? */
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = getContext().getSystemService(PowerManager.class);
        JSObject r = new JSObject();
        r.put("unrestricted", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        call.resolve(r);
    }

    /** Demande à Android de laisser l'agenda fonctionner en arrière-plan (fenêtre « Autoriser »). */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(ask);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            try {
                getContext().startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                call.resolve();
            } catch (ActivityNotFoundException e2) {
                call.reject("Réglages indisponibles", "no_settings");
            }
        }
    }

    @PluginMethod
    public void openChannelSettings(PluginCall call) {
        String channel = call.getString("channelId", "");
        Intent intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                .putExtra(Settings.EXTRA_CHANNEL_ID, channel)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            openNotificationSettings(call);
        }
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Réglages indisponibles", "no_settings");
        }
    }
}
