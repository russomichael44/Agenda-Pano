package com.agendaequipe.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Logique des rappels en arrière-plan, sans dépendance Android (testable sur ordinateur).
 *
 * Quand l'appli est fermée, le téléphone ne reçoit plus les tâches ajoutées sur les autres
 * appareils. Le service d'arrière-plan lit donc lui-même dans la base Firestore les tâches
 * modifiées depuis la dernière réception de l'appli (champ « sv » posé par le serveur),
 * les combine avec la copie locale de l'appli et en déduit les alertes à programmer.
 *
 * Les calculs (heure de début, clé et numéro d'alerte, textes) reprennent exactement ceux
 * de src/app.js pour que les deux côtés désignent les mêmes rappels.
 */
public final class AgendaPlan {

    private AgendaPlan() {
    }

    static final long LATE_WINDOW = 2 * 3600_000L;   // comme check() : alerte encore possible 2 h après le début
    static final int MAX_ALARMS = 60;

    private static final Pattern DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final Pattern HOUR = Pattern.compile("\\d{2}:\\d{2}");
    private static final String[] JOURS = {"dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"};
    private static final String[] MOIS = {"janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
            "septembre", "octobre", "novembre", "décembre"};

    /* ---------- mêmes calculs que l'appli ---------- */

    /** notifId() de app.js : h = (h * 31 + code) | 0, puis |h| % 2e9 + 1. */
    public static int notifId(String s) {
        int h = 7;
        for (int i = 0; i < s.length(); i++) h = h * 31 + s.charAt(i);
        return (int) (Math.abs((long) h) % 2000000000L) + 1;
    }

    static String num(double r) {
        return r == Math.rint(r) && !Double.isInfinite(r) ? Long.toString((long) r) : Double.toString(r);
    }

    /** alertKey() de app.js : id@date+heure/rappel. */
    public static String alertKey(JSONObject e) {
        return e.optString("id") + "@" + e.optString("date") + e.optString("heure") + "/" + num(e.optDouble("rappel", 30));
    }

    /** Clé de l'alerte si la tâche doit sonner (pas faite, alerte demandée), sinon null. */
    public static String activeKey(JSONObject e) {
        if (e == null || e.optBoolean("fait", false) || e.optDouble("rappel", 30) < 0) return null;
        return alertKey(e);
    }

    static String str(JSONObject o, String k) {
        return o == null || o.isNull(k) ? "" : o.optString(k, "");
    }

    static String cut(String s, int n) {
        return s.length() > n ? s.substring(0, n) : s;
    }

    /** clean() de app.js (champs utiles aux rappels), avec l'identifiant en plus. */
    public static JSONObject clean(JSONObject raw, String id, ZoneId zone) {
        JSONObject e = new JSONObject();
        try {
            String titre = str(raw, "titre");
            String date = str(raw, "date");
            String heure = str(raw, "heure");
            double r = rappel(raw.opt("rappel"));
            e.put("id", id);
            e.put("titre", cut(titre.isEmpty() ? "Sans titre" : titre, 200));
            e.put("date", DATE.matcher(date).matches() ? date : LocalDate.now(zone).toString());
            e.put("heure", HOUR.matcher(heure).matches() ? heure : "");
            e.put("rappel", Double.isNaN(r) || Double.isInfinite(r) ? 30 : r);
            e.put("qui", cut(str(raw, "qui"), 80));
            e.put("note", cut(str(raw, "note"), 1000));
            e.put("fait", raw.optBoolean("fait", false));
        } catch (JSONException ignored) {
        }
        return e;
    }

    /** Number(e.rappel) de app.js (absent ou illisible : NaN, remplacé par 30 min). */
    static double rappel(Object v) {
        if (v == null) return Double.NaN;
        if (v == JSONObject.NULL) return 0;
        if (v instanceof Number) return ((Number) v).doubleValue();
        if (v instanceof Boolean) return (Boolean) v ? 1 : 0;
        String t = String.valueOf(v).trim();
        if (t.isEmpty()) return 0;
        try {
            return Double.parseDouble(t);
        } catch (NumberFormatException ex) {
            return Double.NaN;
        }
    }

    /** start() de app.js : la date à l'heure indiquée, ou à 8 h pour une journée entière (heure locale). */
    public static long start(JSONObject e, ZoneId zone) {
        LocalDate d = LocalDate.parse(e.optString("date"));
        String h = e.optString("heure");
        int hh = 8, mm = 0;
        if (!h.isEmpty()) {
            hh = Integer.parseInt(h.substring(0, 2));
            mm = Integer.parseInt(h.substring(3, 5));
        }
        return d.atTime(hh, mm).atZone(zone).toInstant().toEpochMilli();
    }

    public static long trigger(JSONObject e, ZoneId zone) {
        return start(e, zone) - Math.round(e.optDouble("rappel", 30) * 60000);
    }

    static String fDay(String date) {
        LocalDate d = LocalDate.parse(date);
        return JOURS[d.getDayOfWeek().getValue() % 7] + " " + d.getDayOfMonth() + " " + MOIS[d.getMonthValue() - 1];
    }

    static String cap1(String s) {
        return s.isEmpty() ? s : s.substring(0, 1).toUpperCase() + s.substring(1);
    }

    static String hh(String h) {
        return h.replace(':', 'h');
    }

    /** whenText() de app.js : texte d'une alerte qui sonne à son heure. */
    public static String whenText(JSONObject e) {
        String date = e.optString("date"), heure = e.optString("heure");
        if (heure.isEmpty()) return cap1(fDay(date)) + ", toute la journée";
        double r = e.optDouble("rappel", 30);
        String at = "à " + hh(heure);
        if (r <= 0) return "Maintenant, " + at;
        if (r < 60) return "Dans " + num(r) + " min, " + at;
        if (r < 1440 && r % 60 == 0) return "Dans " + num(r / 60) + " h, " + at;
        if (r == 1440) return "Demain " + at;
        return cap1(fDay(date)) + " " + at;
    }

    /** Texte d'une alerte reçue en retard (tâche apprise après l'heure de l'alerte). */
    public static String lateText(JSONObject e, long now, ZoneId zone) {
        String date = e.optString("date"), heure = e.optString("heure");
        LocalDate today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate();
        LocalDate d = LocalDate.parse(date);
        String day = d.equals(today) ? "Aujourd'hui" : d.equals(today.plusDays(1)) ? "Demain" : cap1(fDay(date));
        return heure.isEmpty() ? day + ", toute la journée" : day + " à " + hh(heure);
    }

    public static String body(JSONObject e, String when) {
        String qui = e.optString("qui");
        return qui.isEmpty() ? when : when + " · Pour " + qui;
    }

    public static String bigBody(JSONObject e, String body) {
        String note = e.optString("note");
        return note.isEmpty() ? body : body + "\n" + note;
    }

    /* ---------- données de l'appli ---------- */

    public static JSONObject parseObj(String s) {
        if (s == null) return null;
        try {
            Object v = new org.json.JSONTokener(s).nextValue();
            return v instanceof JSONObject ? (JSONObject) v : null;
        } catch (JSONException e) {
            return null;
        }
    }

    /** Tâches de la copie locale de l'appli (clé agendaEquipe.v1). */
    public static Map<String, JSONObject> localEvents(String lsJson, ZoneId zone) {
        Map<String, JSONObject> m = new HashMap<>();
        JSONObject ls = parseObj(lsJson);
        JSONArray arr = ls == null ? null : ls.optJSONArray("events");
        if (arr == null) return m;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject e = arr.optJSONObject(i);
            if (e == null || str(e, "id").isEmpty()) continue;
            m.put(str(e, "id"), clean(e, str(e, "id"), zone));
        }
        return m;
    }

    /** Tâches modifiées sur cet appareil et pas encore envoyées (clé agendaEquipe.outbox). */
    public static Set<String> outboxIds(String outJson) {
        Set<String> s = new HashSet<>();
        JSONObject o = parseObj(outJson);
        if (o == null) return s;
        for (Iterator<String> it = o.keys(); it.hasNext(); ) {
            String k = it.next();
            if (k.startsWith("events/")) s.add(k.substring(7));
        }
        return s;
    }

    /** Copie locale + modifications reçues par le service (sauf celles en attente d'envoi ici). */
    public static Map<String, JSONObject> merged(Map<String, JSONObject> local, Set<String> outbox, JSONObject docs, ZoneId zone) {
        Map<String, JSONObject> m = new HashMap<>(local);
        if (docs == null) return m;
        for (Iterator<String> it = docs.keys(); it.hasNext(); ) {
            String id = it.next();
            JSONObject d = docs.optJSONObject(id);
            if (d == null || outbox.contains(id)) continue;
            if (d.optBoolean("del", false)) m.remove(id);
            else m.put(id, clean(d, id, zone));
        }
        return m;
    }

    /* ---------- plan des alertes ---------- */

    public static final class Alarm {
        public final String id, key;
        public final int nid;
        public final long at;
        public final JSONObject event;

        Alarm(JSONObject e, String key, long at) {
            this.event = e;
            this.id = e.optString("id");
            this.key = key;
            this.nid = notifId(key);
            this.at = at;
        }
    }

    public static final class Plan {
        /** alertes futures à programmer par le service */
        public final List<Alarm> alarms = new ArrayList<>();
        /** alertes déjà dépassées (tâche apprise trop tard) à afficher tout de suite */
        public final List<Alarm> now = new ArrayList<>();
        /** alertes programmées par l'appli devenues fausses (tâche supprimée, faite ou déplacée ailleurs) */
        public final Set<Integer> stale = new LinkedHashSet<>();
    }

    /**
     * Les alertes des tâches que l'appli connaît déjà, telles quelles, sont programmées par l'appli
     * elle-même (notifications Capacitor) : le service ne s'occupe que des différences.
     */
    public static Plan plan(Map<String, JSONObject> local, Map<String, JSONObject> merged, Set<String> notified, long now, ZoneId zone) {
        Plan p = new Plan();
        Set<String> ids = new HashSet<>(local.keySet());
        ids.addAll(merged.keySet());
        for (String id : ids) {
            String keyL = activeKey(local.get(id)), keyM = activeKey(merged.get(id));
            if (keyL != null && !keyL.equals(keyM)) p.stale.add(notifId(keyL));
            if (keyM == null || keyM.equals(keyL) || notified.contains(keyM)) continue;
            JSONObject e = merged.get(id);
            long s, trig;
            try {
                s = start(e, zone);
                trig = trigger(e, zone);
            } catch (RuntimeException ex) {
                continue;
            }
            if (trig > now) p.alarms.add(new Alarm(e, keyM, trig));
            else if (now < s + LATE_WINDOW) p.now.add(new Alarm(e, keyM, trig));
        }
        Collections.sort(p.alarms, (a, b) -> Long.compare(a.at, b.at));
        while (p.alarms.size() > MAX_ALARMS) p.alarms.remove(p.alarms.size() - 1);
        Collections.sort(p.now, (a, b) -> Long.compare(a.at, b.at));
        return p;
    }

    /* ---------- lecture dans Firestore (API REST) ---------- */

    public static final class Doc {
        public final String id;
        public final JSONObject data;
        public final long s;
        public final int n;

        Doc(String id, JSONObject data, long s, int n) {
            this.id = id;
            this.data = data;
            this.s = s;
            this.n = n;
        }
    }

    /** Adresse de la requête sur la collection des tâches de l'équipe. */
    public static String queryUrl(String host, String projectId, String code, String apiKey) {
        try {
            String u = host + "/v1/projects/" + URLEncoder.encode(projectId, "UTF-8") + "/databases/(default)/documents/equipes/"
                    + URLEncoder.encode(code, "UTF-8") + ":runQuery";
            if (apiKey != null && !apiKey.isEmpty()) u += "?key=" + URLEncoder.encode(apiKey, "UTF-8");
            return u;
        } catch (java.io.UnsupportedEncodingException e) {
            throw new IllegalStateException(e);
        }
    }

    static String stamp(long s, int n) {
        return Instant.ofEpochSecond(s, n).toString();
    }

    /** Valeur Firestore (stringValue, integerValue…) vers une valeur JSON ordinaire. */
    static Object value(JSONObject v) throws JSONException {
        if (v == null) return JSONObject.NULL;
        if (v.has("stringValue")) return v.getString("stringValue");
        if (v.has("integerValue")) return Long.parseLong(v.getString("integerValue"));
        if (v.has("doubleValue")) return v.getDouble("doubleValue");
        if (v.has("booleanValue")) return v.getBoolean("booleanValue");
        if (v.has("timestampValue")) return v.getString("timestampValue");
        if (v.has("mapValue")) return fields(v.getJSONObject("mapValue").optJSONObject("fields"));
        if (v.has("arrayValue")) {
            JSONArray out = new JSONArray(), in = v.getJSONObject("arrayValue").optJSONArray("values");
            if (in != null) for (int i = 0; i < in.length(); i++) out.put(value(in.optJSONObject(i)));
            return out;
        }
        return JSONObject.NULL;
    }

    static JSONObject fields(JSONObject f) throws JSONException {
        JSONObject o = new JSONObject();
        if (f == null) return o;
        for (Iterator<String> it = f.keys(); it.hasNext(); ) {
            String k = it.next();
            o.put(k, value(f.optJSONObject(k)));
        }
        return o;
    }

    /** Réponse de runQuery -> documents (dans l'ordre du champ sv). */
    public static List<Doc> parseQuery(String body) throws JSONException {
        List<Doc> out = new ArrayList<>();
        JSONArray arr = new JSONArray(body);
        for (int i = 0; i < arr.length(); i++) {
            JSONObject r = arr.optJSONObject(i);
            JSONObject d = r == null ? null : r.optJSONObject("document");
            if (d == null) continue;
            String name = d.optString("name");
            String id = name.substring(name.lastIndexOf('/') + 1);
            JSONObject data = fields(d.optJSONObject("fields"));
            long s = 0;
            int n = 0;
            if (data.has("sv")) {
                Instant t = Instant.parse(data.getString("sv"));
                s = t.getEpochSecond();
                n = t.getNano();
            }
            out.add(new Doc(id, data, s, n));
        }
        return out;
    }

    static String queryBody(long s, int n, int limit) throws JSONException {
        JSONObject ts = new JSONObject().put("timestampValue", stamp(s, n));
        JSONObject filter = new JSONObject().put("fieldFilter", new JSONObject()
                .put("field", new JSONObject().put("fieldPath", "sv"))
                .put("op", "GREATER_THAN")
                .put("value", ts));
        JSONObject q = new JSONObject()
                .put("from", new JSONArray().put(new JSONObject().put("collectionId", "events")))
                .put("where", filter)
                .put("orderBy", new JSONArray().put(new JSONObject()
                        .put("field", new JSONObject().put("fieldPath", "sv"))
                        .put("direction", "ASCENDING")))
                .put("limit", limit);
        return new JSONObject().put("structuredQuery", q).toString();
    }

    /** Tâches modifiées après l'instant (s, n), par paquets, au plus maxPages paquets. */
    public static List<Doc> fetchSince(String url, long s, int n, int pageSize, int maxPages) throws Exception {
        List<Doc> all = new ArrayList<>();
        for (int page = 0; page < maxPages; page++) {
            List<Doc> got = parseQuery(post(url, queryBody(s, n, pageSize)));
            all.addAll(got);
            if (got.size() < pageSize) break;
            Doc last = got.get(got.size() - 1);
            if (last.s == 0 && last.n == 0) break;
            s = last.s;
            n = last.n;
        }
        return all;
    }

    static String post(String url, String json) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            byte[] b = json.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = c.getOutputStream()) {
                os.write(b);
            }
            int code = c.getResponseCode();
            InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            if (is != null) {
                try (InputStream in = is) {
                    byte[] buf = new byte[8192];
                    int k;
                    while ((k = in.read(buf)) > 0) bo.write(buf, 0, k);
                }
            }
            String body = bo.toString("UTF-8");
            if (code >= 400) throw new java.io.IOException("Firestore HTTP " + code + " " + cut(body, 300));
            return body;
        } finally {
            c.disconnect();
        }
    }
}
