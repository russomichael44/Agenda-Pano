package com.agendaequipe.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.Timestamp;
import com.google.firebase.firestore.DocumentChange;
import com.google.firebase.firestore.FirebaseFirestore;
import com.google.firebase.firestore.FirebaseFirestoreException;
import com.google.firebase.firestore.ListenerRegistration;
import com.google.firebase.firestore.MetadataChanges;
import com.google.firebase.firestore.QueryDocumentSnapshot;
import com.google.firebase.firestore.QuerySnapshot;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Connexion en direct à la base, appli fermée : les tâches et rappels de notes ajoutés ou modifiés
 * sur un autre appareil arrivent en quelques secondes, et leur alerte est programmée tout de suite
 * (BackgroundSync). Service de premier plan, avec une notification discrète « Alertes de l'équipe
 * actives » : Android le laisse tourner et garde son accès au réseau même téléphone en veille.
 * L'alarme de contrôle de BackgroundSync le relance s'il a été arrêté, et rattrape ce qui aurait
 * été manqué pendant une coupure.
 */
public class LiveSyncService extends Service {

    static final String CH_FOND = "fond";
    static final int NOTIF_ID = 4472;
    private static final String EXTRA_REFRESH = "refresh";

    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private final List<ListenerRegistration> regs = new ArrayList<>();
    private FirebaseFirestore db;
    private String dbKey = "", key = "";

    /** Démarre (ou relance) le service ; false si Android refuse de le démarrer maintenant. */
    public static boolean start(Context c, boolean refresh) {
        Intent i = new Intent(c, LiveSyncService.class).putExtra(EXTRA_REFRESH, refresh);
        try {
            c.startForegroundService(i);
            return true;
        } catch (RuntimeException e) {   // démarrage en arrière-plan refusé (Android 12 et plus)
            Log.w(BackgroundSync.TAG, "connexion en direct non démarrée : " + e);
            return false;
        }
    }

    public static void stop(Context c) {
        c.stopService(new Intent(c, LiveSyncService.class));
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        foreground();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!foreground()) return START_NOT_STICKY;
        final boolean refresh = intent != null && intent.getBooleanExtra(EXTRA_REFRESH, false);
        exec.execute(() -> connect(refresh));
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        exec.execute(() -> {   // sur le fil de l'écoute ; plus aucun événement après remove()
            unlisten();
            exec.shutdown();
        });
        super.onDestroy();
    }

    /* ---------- notification du service ---------- */

    private boolean foreground() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CH_FOND) == null) {
            NotificationChannel ch = new NotificationChannel(CH_FOND, "Alertes de l'équipe en direct", NotificationManager.IMPORTANCE_MIN);
            ch.setDescription("Notification discrète pendant que l'agenda reçoit les tâches ajoutées sur les autres appareils");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, NOTIF_ID, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, CH_FOND)
                .setSmallIcon(R.drawable.ic_stat_agenda)
                .setColor(0xFF0B1F4B)
                .setContentTitle("Alertes de l'équipe actives")
                .setContentText("Les tâches ajoutées sur les autres appareils sonnent ici, même appli fermée.")
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(pi)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(NOTIF_ID, n);
            return true;
        } catch (RuntimeException e) {
            Log.w(BackgroundSync.TAG, "service de premier plan refusé : " + e);
            stopSelf();
            return false;
        }
    }

    /* ---------- écoute de la base ---------- */

    private void connect(boolean refresh) {
        Context c = getApplicationContext();
        if (refresh) BackgroundSync.run(c, true);   // rattrapage (coupure, téléphone resté hors réseau…)
        BackgroundSync.Live l = BackgroundSync.prepare(c);
        if (l == null) {
            unlisten();
            stopSelf();
            return;
        }
        String k = l.projectId + "|" + l.emu + "|" + l.code;
        if (!refresh && k.equals(key) && !regs.isEmpty()) return;   // déjà à l'écoute
        unlisten();
        try {
            if (db == null || !dbKey.equals(l.projectId + "|" + l.emu)) {
                db = firestore(l);
                dbKey = l.projectId + "|" + l.emu;
            }
            // seulement ce qui a changé depuis le dernier instant reçu : la liste reste courte
            for (int i = 0; i < BackgroundSync.COLS.length; i++) {
                final String col = BackgroundSync.COLS[i];
                regs.add(db.collection("equipes").document(l.code).collection(col)
                        .whereGreaterThan("sv", new Timestamp(l.s[i], l.n[i]))
                        .addSnapshotListener(exec, MetadataChanges.EXCLUDE, (snap, err) -> onSnapshot(col, snap, err)));
            }
            key = k;
            Log.i(BackgroundSync.TAG, "connexion en direct ouverte");
        } catch (RuntimeException e) {
            Log.w(BackgroundSync.TAG, "connexion en direct impossible", e);
            unlisten();
        }
    }

    private void unlisten() {
        for (ListenerRegistration r : regs) r.remove();
        regs.clear();
        key = "";
    }

    private FirebaseFirestore firestore(BackgroundSync.Live l) {
        String name = "fond_" + (l.emu.isEmpty() ? "" : "emu_") + l.projectId.replaceAll("[^A-Za-z0-9_-]", "_");
        FirebaseApp app = null;
        for (FirebaseApp a : FirebaseApp.getApps(this)) if (a.getName().equals(name)) app = a;
        boolean fresh = app == null;
        if (fresh) {
            FirebaseOptions o = new FirebaseOptions.Builder()
                    .setProjectId(l.projectId)
                    .setApiKey(l.apiKey.isEmpty() ? "-" : l.apiKey)
                    .setApplicationId(l.appId.isEmpty() ? "1:0:android:0" : l.appId)
                    .build();
            app = FirebaseApp.initializeApp(this, o, name);
        }
        FirebaseFirestore f = FirebaseFirestore.getInstance(app);
        if (fresh && !l.emu.isEmpty()) {
            int p = l.emu.lastIndexOf(':');
            f.useEmulator(l.emu.substring(0, p), Integer.parseInt(l.emu.substring(p + 1)));
        }
        return f;
    }

    private void onSnapshot(String col, QuerySnapshot snap, FirebaseFirestoreException err) {
        if (err != null) {   // écoute refusée ou interrompue : l'alarme de contrôle la relancera
            Log.w(BackgroundSync.TAG, "connexion en direct interrompue (" + col + ") : " + err.getMessage());
            key = "";
            return;
        }
        if (snap == null) return;
        List<AgendaPlan.Doc> got = new ArrayList<>();
        for (DocumentChange ch : snap.getDocumentChanges()) {
            if (ch.getType() == DocumentChange.Type.REMOVED) continue;
            QueryDocumentSnapshot d = ch.getDocument();
            Object sv = d.get("sv");
            if (!(sv instanceof Timestamp)) continue;
            Timestamp t = (Timestamp) sv;
            got.add(new AgendaPlan.Doc(d.getId(), json(d.getData()), t.getSeconds(), t.getNanoseconds()));
        }
        if (got.isEmpty()) return;
        Log.i(BackgroundSync.TAG, "reçu en direct : " + got.size() + " (" + col + ")");
        PowerManager pm = getSystemService(PowerManager.class);
        PowerManager.WakeLock wl = pm == null ? null : pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "agenda:direct");
        if (wl != null) wl.acquire(60_000L);
        try {
            Context c = getApplicationContext();
            // point de départ actuel : il change chaque fois que l'appli ouverte a reçu des nouveautés
            BackgroundSync.Live l = BackgroundSync.prepare(c);
            if (l == null) return;
            BackgroundSync.ingest(c, l.base, col, got);
            BackgroundSync.replan(c);
        } finally {
            if (wl != null && wl.isHeld()) wl.release();
        }
    }

    /** Valeurs Firestore -> JSON ordinaire, comme la lecture REST (AgendaPlan.value). */
    static Object jsonValue(Object v) {
        if (v == null) return JSONObject.NULL;
        if (v instanceof String || v instanceof Boolean || v instanceof Long || v instanceof Double || v instanceof Integer) return v;
        if (v instanceof Number) return ((Number) v).doubleValue();
        if (v instanceof Timestamp) return Instant.ofEpochSecond(((Timestamp) v).getSeconds(), ((Timestamp) v).getNanoseconds()).toString();
        if (v instanceof Map) return json((Map<?, ?>) v);
        if (v instanceof List) {
            JSONArray a = new JSONArray();
            for (Object x : (List<?>) v) a.put(jsonValue(x));
            return a;
        }
        return String.valueOf(v);
    }

    static JSONObject json(Map<?, ?> m) {
        JSONObject o = new JSONObject();
        if (m == null) return o;
        for (Map.Entry<?, ?> e : m.entrySet()) {
            try {
                o.put(String.valueOf(e.getKey()), jsonValue(e.getValue()));
            } catch (org.json.JSONException ignored) {
            }
        }
        return o;
    }
}
