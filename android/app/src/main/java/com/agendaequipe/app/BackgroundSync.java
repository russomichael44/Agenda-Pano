package com.agendaequipe.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Rappels même quand l'appli est fermée, pour les tâches et les notes avec rappel ajoutées ou
 * modifiées sur un autre appareil.
 *
 * Un travail périodique (JobScheduler, environ toutes les 15 minutes quand le réseau est là) lit
 * dans la base les tâches et les notes modifiées depuis la dernière réception de l'appli, puis :
 * - programme une alerte pour chaque tâche ou rappel de note nouveau ou déplacé (ReminderReceiver) ;
 * - affiche tout de suite celles dont l'heure d'alerte est déjà passée (jusqu'à 2 h après le début) ;
 * - annule les alertes programmées par l'appli pour des tâches supprimées, faites ou déplacées.
 * À l'ouverture, l'appli reçoit ces modifications et reprend la main sur ses propres alertes.
 */
public final class BackgroundSync {

    private BackgroundSync() {
    }

    static final String TAG = "AgendaFond";
    static final String CH = "rappels-popup";                       // canal des rappels créé par l'appli (app.js)
    static final String ACTION_RAPPEL = "com.agendaequipe.app.RAPPEL";
    static final int JOB_ID = 4471;
    static final long PERIOD = 15 * 60 * 1000L;
    private static final String CAP_PUBLISHER = "com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher";

    // données de l'appli, recopiées par app.js dans les préférences Capacitor
    private static final String APP_PREFS = "CapacitorStorage";
    private static final String K_SYNC = "agendaEquipe.sync", K_LS = "agendaEquipe.v1", K_OUT = "agendaEquipe.outbox";
    // mémoire du service
    private static final String BG_PREFS = "AgendaFond";
    // tables lues dans la base : tâches et notes (les notes peuvent avoir un rappel)
    private static final String[] COLS = {"events", "notes"};
    private static final Object LOCK = new Object();

    /* ---------- marche / arrêt ---------- */

    public static void enable(Context c) {
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js == null || js.getPendingJob(JOB_ID) != null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, SyncJobService.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(PERIOD)
                .setPersisted(true)
                .build();
        try {
            js.schedule(job);
        } catch (RuntimeException e) {
            Log.w(TAG, "programmation impossible", e);
        }
    }

    public static void disable(Context c) {
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js != null) js.cancel(JOB_ID);
        synchronized (LOCK) {
            SharedPreferences bg = bg(c);
            AlarmManager am = c.getSystemService(AlarmManager.class);
            for (int nid : ints(bg.getString("alarms", "[]"))) cancelOwn(c, am, nid);
            bg.edit().clear().commit();
        }
    }

    /* ---------- travail périodique ---------- */

    /** Lit les nouveautés dans la base (si fetch) puis remet les alertes à jour. */
    public static void run(Context c, boolean fetch) {
        SharedPreferences app = app(c), bg = bg(c);
        JSONObject sync = AgendaPlan.parseObj(app.getString(K_SYNC, null));
        JSONObject cfg = sync == null ? null : sync.optJSONObject("cfg");
        String code = sync == null ? "" : AgendaPlan.str(sync, "code");
        if (cfg == null || code.length() < 20 || AgendaPlan.str(cfg, "projectId").isEmpty()) {
            disable(c);   // synchronisation arrêtée dans l'appli
            return;
        }
        // dernier instant reçu par l'appli, pour chaque table
        JSONObject last = sync.optJSONObject("last");
        long[] appS = new long[COLS.length];
        int[] appN = new int[COLS.length];
        StringBuilder base = new StringBuilder(code);
        for (int i = 0; i < COLS.length; i++) {
            JSONObject t = last == null ? null : last.optJSONObject(COLS[i]);
            appS[i] = t == null ? 0 : t.optLong("s", 0);
            appN[i] = t == null ? 0 : t.optInt("n", 0);
            base.append('|').append(appS[i]).append('.').append(appN[i]);
        }
        // repartir de zéro dès que l'appli a reçu des nouveautés (elle les a dans sa copie locale)
        final String b = base.toString();
        long[] curS = new long[COLS.length];
        int[] curN = new int[COLS.length];
        synchronized (LOCK) {
            if (!b.equals(bg.getString("base", ""))) {
                SharedPreferences.Editor ed = bg.edit().putString("base", b).putString("docs", "{}");
                for (int i = 0; i < COLS.length; i++) ed.putLong("s_" + COLS[i], appS[i]).putInt("n_" + COLS[i], appN[i]);
                ed.commit();
            }
            for (int i = 0; i < COLS.length; i++) {
                curS[i] = bg.getLong("s_" + COLS[i], appS[i]);
                curN[i] = bg.getInt("n_" + COLS[i], appN[i]);
            }
        }
        if (fetch) {
            String url = AgendaPlan.queryUrl("https://firestore.googleapis.com", AgendaPlan.str(cfg, "projectId"), code, AgendaPlan.str(cfg, "apiKey"));
            for (int i = 0; i < COLS.length; i++) {
                String col = COLS[i];
                try {
                    List<AgendaPlan.Doc> got = AgendaPlan.fetchSince(url, col, curS[i], curN[i], 300, 5);
                    synchronized (LOCK) {
                        if (b.equals(bg.getString("base", "")) && !got.isEmpty()) {
                            JSONObject docs = obj(bg.getString("docs", "{}"));
                            long s = bg.getLong("s_" + col, appS[i]);
                            int n = bg.getInt("n_" + col, appN[i]);
                            for (AgendaPlan.Doc d : got) {
                                docs.put(col + "/" + d.id, d.data);
                                if (d.s > s || (d.s == s && d.n > n)) {
                                    s = d.s;
                                    n = d.n;
                                }
                            }
                            bg.edit().putString("docs", docs.toString()).putLong("s_" + col, s).putInt("n_" + col, n).commit();
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "lecture de la base impossible (" + col + ") : " + e.getMessage());
                }
            }
        }
        replan(c);
    }

    /** Recalcule les alertes à partir de la copie locale de l'appli et des nouveautés gardées. */
    public static void replan(Context c) {
        synchronized (LOCK) {
            SharedPreferences app = app(c), bg = bg(c);
            if (bg.getString("base", "").isEmpty()) return;
            ZoneId zone = ZoneId.systemDefault();
            long now = System.currentTimeMillis();
            Map<String, JSONObject> local = AgendaPlan.localItems(app.getString(K_LS, null), zone);
            Map<String, JSONObject> merged = AgendaPlan.merged(local, AgendaPlan.outboxKeys(app.getString(K_OUT, null)), obj(bg.getString("docs", "{}")), zone);
            Set<String> notified = strings(bg.getString("notified", "[]"));
            AgendaPlan.Plan plan = AgendaPlan.plan(local, merged, notified, now, zone);

            AlarmManager am = c.getSystemService(AlarmManager.class);
            for (int nid : ints(bg.getString("alarms", "[]"))) cancelOwn(c, am, nid);
            for (int nid : plan.stale) cancelCapacitor(c, am, nid);
            JSONArray set = new JSONArray();
            for (AgendaPlan.Alarm a : plan.alarms) {
                if (setAlarm(c, am, a)) set.put(a.nid);
            }
            for (AgendaPlan.Alarm a : plan.now) {
                String body = AgendaPlan.body(a.event, AgendaPlan.lateText(a.event, now, zone));
                if (post(c, a, body)) notified.add(a.key);
            }
            bg.edit().putString("alarms", set.toString()).putString("notified", trim(notified)).commit();
        }
    }

    /** Une alerte programmée par le service sonne : on vérifie qu'elle est toujours d'actualité. */
    public static void onAlarm(Context c, String id, String key) {
        if (id == null || key == null) return;
        synchronized (LOCK) {
            SharedPreferences app = app(c), bg = bg(c);
            if (bg.getString("base", "").isEmpty()) return;
            ZoneId zone = ZoneId.systemDefault();
            Map<String, JSONObject> local = AgendaPlan.localItems(app.getString(K_LS, null), zone);
            Map<String, JSONObject> merged = AgendaPlan.merged(local, AgendaPlan.outboxKeys(app.getString(K_OUT, null)), obj(bg.getString("docs", "{}")), zone);
            Set<String> notified = strings(bg.getString("notified", "[]"));
            String mk = AgendaPlan.mapKey(key, id);
            JSONObject e = merged.get(mk);
            // toujours le même élément, à la même heure, pas fait, et pas déjà pris en charge par l'appli
            if (key.equals(AgendaPlan.activeKey(e)) && !key.equals(AgendaPlan.activeKey(local.get(mk))) && !notified.contains(key)) {
                AgendaPlan.Alarm a = new AgendaPlan.Alarm(e, key, System.currentTimeMillis());
                if (post(c, a, AgendaPlan.body(e, AgendaPlan.whenText(e, zone)))) notified.add(key);
            }
            JSONArray left = new JSONArray();
            int nid = AgendaPlan.notifId(key);
            for (int x : ints(bg.getString("alarms", "[]"))) if (x != nid) left.put(x);
            bg.edit().putString("alarms", left.toString()).putString("notified", trim(notified)).commit();
        }
    }

    /* ---------- alarmes ---------- */

    private static PendingIntent ownIntent(Context c, int nid, Intent extras, int flag) {
        Intent i = new Intent(c, ReminderReceiver.class).setAction(ACTION_RAPPEL);
        if (extras != null) i.putExtras(extras);
        return PendingIntent.getBroadcast(c, nid, i, flag | PendingIntent.FLAG_IMMUTABLE);
    }

    private static boolean setAlarm(Context c, AlarmManager am, AgendaPlan.Alarm a) {
        if (am == null) return false;
        Intent x = new Intent().putExtra("id", a.id).putExtra("key", a.key);
        PendingIntent pi = ownIntent(c, a.nid, x, PendingIntent.FLAG_UPDATE_CURRENT);
        boolean exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();
        try {
            if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, a.at, pi);
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, a.at, pi);
            return true;
        } catch (SecurityException e) {
            try {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, a.at, pi);
                return true;
            } catch (RuntimeException e2) {
                return false;
            }
        }
    }

    private static void cancelOwn(Context c, AlarmManager am, int nid) {
        PendingIntent pi = ownIntent(c, nid, null, PendingIntent.FLAG_NO_CREATE);
        if (pi != null) {
            if (am != null) am.cancel(pi);
            pi.cancel();
        }
    }

    /** Annule une alerte programmée par l'appli (même intention que le module Capacitor des notifications). */
    private static void cancelCapacitor(Context c, AlarmManager am, int nid) {
        Intent i = new Intent().setComponent(new ComponentName(c, CAP_PUBLISHER));
        int flags = PendingIntent.FLAG_NO_CREATE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        try {
            PendingIntent pi = PendingIntent.getBroadcast(c, nid, i, flags);
            if (pi != null) {
                if (am != null) am.cancel(pi);
                pi.cancel();
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "annulation impossible", e);
        }
    }

    /* ---------- notification ---------- */

    private static void ensureChannel(Context c, NotificationManager nm) {
        if (nm.getNotificationChannel(CH) != null) return;
        NotificationChannel ch = new NotificationChannel(CH, "Rappels de l'agenda", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Alertes des tâches et rendez-vous, affichées en haut de l'écran");
        ch.enableVibration(true);
        ch.enableLights(true);
        ch.setLightColor(0xFFE0115F);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        Uri snd = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + c.getPackageName() + "/raw/rappel");
        ch.setSound(snd, new AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .build());
        nm.createNotificationChannel(ch);
    }

    private static boolean post(Context c, AgendaPlan.Alarm a, String body) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || !NotificationManagerCompat.from(c).areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        ensureChannel(c, nm);
        JSONObject e = a.event;
        String title = e.optString("titre", "Rappel");
        // toucher la notification ouvre l'appli sur le jour de la tâche, comme les rappels programmés par l'appli
        Intent open = new Intent(c, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try {
            JSONObject extra = new JSONObject().put("id", a.id).put("key", a.key);
            if (AgendaPlan.isNote(e)) extra.put("note", true);
            else extra.put("date", e.optString("date"));
            JSONObject src = new JSONObject().put("id", a.nid).put("title", title).put("body", body).put("extra", extra);
            open.putExtra("LocalNotificationId", a.nid)
                    .putExtra("LocalNotificationUserAction", "tap")
                    .putExtra("LocalNotficationObject", src.toString());
        } catch (JSONException ignored) {
        }
        PendingIntent pi = PendingIntent.getActivity(c, a.nid, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(c, CH)
                .setSmallIcon(R.drawable.ic_stat_agenda)
                .setColor(0xFFE0115F)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(AgendaPlan.bigBody(e, body)))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis())
                .setContentIntent(pi)
                .build();
        try {
            nm.notify(a.nid, n);
            return true;
        } catch (RuntimeException ex) {
            Log.w(TAG, "notification impossible", ex);
            return false;
        }
    }

    /* ---------- petites aides ---------- */

    private static SharedPreferences app(Context c) {
        return c.getSharedPreferences(APP_PREFS, Context.MODE_PRIVATE);
    }

    private static SharedPreferences bg(Context c) {
        return c.getSharedPreferences(BG_PREFS, Context.MODE_PRIVATE);
    }

    private static JSONObject obj(String s) {
        JSONObject o = AgendaPlan.parseObj(s);
        return o == null ? new JSONObject() : o;
    }

    private static List<Integer> ints(String s) {
        List<Integer> l = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(s);
            for (int i = 0; i < a.length(); i++) l.add(a.getInt(i));
        } catch (JSONException ignored) {
        }
        return l;
    }

    private static Set<String> strings(String s) {
        Set<String> l = new LinkedHashSet<>();
        try {
            JSONArray a = new JSONArray(s);
            for (int i = 0; i < a.length(); i++) l.add(a.getString(i));
        } catch (JSONException ignored) {
        }
        return l;
    }

    /** garde les 300 dernières alertes affichées */
    private static String trim(Set<String> s) {
        List<String> l = new ArrayList<>(s);
        return new JSONArray(l.subList(Math.max(0, l.size() - 300), l.size())).toString();
    }
}
