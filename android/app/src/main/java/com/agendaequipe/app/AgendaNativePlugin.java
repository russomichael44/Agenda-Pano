package com.agendaequipe.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.provider.CalendarContract;
import android.provider.Settings;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Petites fonctions natives de l'agenda :
 * - ouvrir le calendrier du téléphone avec une tâche pré-remplie ;
 * - ouvrir les réglages de notifications de l'appli, ou ceux du canal des rappels
 *   (là où se trouve l'option « Afficher en pop-up / en haut de l'écran »).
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
