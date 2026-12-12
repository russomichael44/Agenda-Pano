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
 *
 * Tâches et notes avec un rappel sont ramenées à la même forme : {id, kind ("e" ou "n"), titre,
 * date, heure, rappel (avance en minutes), qui, note (texte affiché), fait}. Une note sans rappel
 * compte comme « faite » (rien à faire sonner). Les tables sont indexées comme la file d'envoi de
 * l'appli : « events/<id> » et « notes/<id> ».
 */
public final class AgendaPlan {

    private AgendaPlan() {
    }

    static final long LATE_WINDOW = 2 * 3600_000L;   // comme check() : alerte encore possible 2 h après le début
    static final int MAX_ALARMS = 60;

    private static final Pattern DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final Pattern HOUR = Pattern.compile("\\d{2}:\\d{2}");
    /** alerte à une heure choisie (AAAA-MM-JJTHH:MM, heure locale), comme ALR de app.js */
    private static final Pattern ALERTE = Pattern.compile("(\\d{4}-\\d{2}-\\d{2})T([01]\\d|2[0-3]):[0-5]\\d");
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

    /** alertKey() de app.js : id@date+heure/rappel, ou /alerte pour une heure choisie. */
    public static String alertKey(JSONObject e) {
        String a = e.optString("alerte");
        return e.optString("id") + "@" + e.optString("date") + e.optString("heure") + "/" + (a.isEmpty() ? num(e.optDouble("rappel", 30)) : a);
    }

    /** alOk() de app.js : heure d'alerte valide (date réelle, année sur 4 chiffres à partir de 1000). */
    static boolean alerteOk(String s) {
        java.util.regex.Matcher m = ALERTE.matcher(s);
        if (!m.matches()) return false;
        try {
            return LocalDate.parse(m.group(1)).getYear() >= 1000;
        } catch (RuntimeException ex) {
            return false;
        }
    }

    static boolean isNote(JSONObject e) {
        return "n".equals(e.optString("kind"));
    }

    /** noteKey() de app.js : n:id@date+heure. */
    public static String noteKey(JSONObject n) {
        return "n:" + n.optString("id") + "@" + n.optString("date") + n.optString("heure");
    }

    /** Clé de l'alerte si l'élément doit sonner (tâche pas faite avec alerte, note avec rappel), sinon null. */
    public static String activeKey(JSONObject e) {
        if (e == null || e.optBoolean("fait", false)) return null;
        if (isNote(e)) return noteKey(e);
        if (e.optString("alerte").isEmpty() && e.optDouble("rappel", 30) < 0) return null;
        return alertKey(e);
    }

    /** Table où chercher l'élément d'une clé d'alerte. */
    public static String mapKey(String alertKey, String id) {
        return (alertKey.startsWith("n:") ? "notes/" : "events/") + id;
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
            String alerte = str(raw, "alerte");
            e.put("alerte", raw.opt("alerte") instanceof String && alerteOk(alerte) ? alerte : "");
            e.put("qui", cut(str(raw, "qui"), 80));
            e.put("note", cut(str(raw, "note"), 1000));
            e.put("fait", raw.optBoolean("fait", false));
        } catch (JSONException ignored) {
        }
        return e;
    }

    /** trim() de JavaScript (espaces Unicode compris). */
    static String jsTrim(String s) {
        int a = 0, b = s.length();
        while (a < b && (Character.isWhitespace(s.charAt(a)) || Character.isSpaceChar(s.charAt(a)) || s.charAt(a) == '\uFEFF')) a++;
        while (b > a && (Character.isWhitespace(s.charAt(b - 1)) || Character.isSpaceChar(s.charAt(b - 1)) || s.charAt(b - 1) == '\uFEFF')) b--;
        return s.substring(a, b);
    }

    /** cleanN() de app.js (rappel) + nTitle() / nExcerpt() : une note mise sous la forme d'une tâche. */
    public static JSONObject cleanNote(JSONObject raw, String id) {
        JSONObject e = new JSONObject();
        try {
            String rDate = str(raw, "rDate"), rHeure = str(raw, "rHeure");
            if (!DATE.matcher(rDate).matches()) rDate = "";
            if (rDate.isEmpty() || !HOUR.matcher(rHeure).matches()) rHeure = "";
            String titre = cut(str(raw, "titre"), 200);
            List<String> lines = new ArrayList<>();
            for (String l : cut(str(raw, "texte"), 20000).split("\n", -1)) {
                String t = jsTrim(l);
                if (!t.isEmpty()) lines.add(t);
            }
            String title = !titre.isEmpty() ? titre : !lines.isEmpty() ? lines.get(0) : "Note";
            List<String> rest = titre.isEmpty() && !lines.isEmpty() ? lines.subList(1, lines.size()) : lines;
            e.put("id", id);
            e.put("kind", "n");
            e.put("titre", cut(title, 120));
            e.put("date", rDate);
            e.put("heure", rHeure);
            e.put("rappel", 0);
            e.put("qui", "");
            e.put("note", cut(String.join(" · ", rest), 300));
            e.put("fait", rDate.isEmpty());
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

    /** alAt() de app.js : l'heure d'alerte choisie (heure locale). */
    public static long alertAt(JSONObject e, ZoneId zone) {
        String a = e.optString("alerte");
        return LocalDate.parse(a.substring(0, 10)).atTime(Integer.parseInt(a.substring(11, 13)), Integer.parseInt(a.substring(14, 16)))
                .atZone(zone).toInstant().toEpochMilli();
    }

    /** trigOf() de app.js : l'heure choisie, sinon le début moins l'avance. */
    public static long trigger(JSONObject e, ZoneId zone) {
        if (!e.optString("alerte").isEmpty()) return alertAt(e, zone);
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

    /** whenText() de app.js (nWhenText() pour une note) : texte d'une alerte qui sonne à son heure. */
    public static String whenText(JSONObject e, ZoneId zone) {
        String date = e.optString("date"), heure = e.optString("heure");
        if (isNote(e)) return heure.isEmpty() ? "Rappel de note · " + cap1(fDay(date)) : "Rappel de note à " + hh(heure);
        if (heure.isEmpty()) return cap1(fDay(date)) + ", toute la journée";
        double r = e.optString("alerte").isEmpty() ? e.optDouble("rappel", 30)
                : Math.round((start(e, zone) - alertAt(e, zone)) / 60000.0);
        String at = "à " + hh(heure);
        if (r < 0) return cap1(fDay(date)) + " " + at;
        if (r == 0) return "Maintenant, " + at;
        if (r < 60) return "Dans " + num(r) + " min, " + at;
        if (r < 1440 && r % 60 == 0) return "Dans " + num(r / 60) + " h, " + at;
        if (r < 1440 && r == Math.rint(r)) return "Dans " + (long) Math.floor(r / 60) + " h " + (((long) r % 60) < 10 ? "0" : "") + ((long) r % 60) + ", " + at;
        if (r == 1440) return "Demain " + at;
        return cap1(fDay(date)) + " " + at;
    }

    /** Texte d'une alerte reçue en retard (tâche apprise après l'heure de l'alerte). */
    public static String lateText(JSONObject e, long now, ZoneId zone) {
        String date = e.optString("date"), heure = e.optString("heure");
        LocalDate today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate();
        LocalDate d = LocalDate.parse(date);
        String day = d.equals(today) ? "Aujourd'hui" : d.equals(today.plusDays(1)) ? "Demain" : cap1(fDay(date));
        if (isNote(e)) return "Rappel de note · " + (heure.isEmpty() ? day : day + " à " + hh(heure));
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

    /** Élément d'agenda (tâche ou note) à partir d'un document, selon sa table. */
    static JSONObject item(String col, JSONObject raw, String id, ZoneId zone) {
        return "notes".equals(col) ? cleanNote(raw, id) : clean(raw, id, zone);
    }

    /** Tâches et notes de la copie locale de l'appli (clé agendaEquipe.v1). */
    public static Map<String, JSONObject> localItems(String lsJson, ZoneId zone) {
        Map<String, JSONObject> m = new HashMap<>();
        JSONObject ls = parseObj(lsJson);
        if (ls == null) return m;
        for (String col : new String[]{"events", "notes"}) {
            JSONArray arr = ls.optJSONArray(col);
            if (arr == null) continue;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject e = arr.optJSONObject(i);
                if (e == null || str(e, "id").isEmpty()) continue;
                m.put(col + "/" + str(e, "id"), item(col, e, str(e, "id"), zone));
            }
        }
        return m;
    }

    /** Éléments modifiés sur cet appareil et pas encore envoyés (clé agendaEquipe.outbox). */
    public static Set<String> outboxKeys(String outJson) {
        Set<String> s = new HashSet<>();
        JSONObject o = parseObj(outJson);
        if (o == null) return s;
        for (Iterator<String> it = o.keys(); it.hasNext(); ) s.add(it.next());
        return s;
    }

    /** Copie locale + modifications reçues par le service (sauf celles en attente d'envoi ici). */
    public static Map<String, JSONObject> merged(Map<String, JSONObject> local, Set<String> outbox, JSONObject docs, ZoneId zone) {
        Map<String, JSONObject> m = new HashMap<>(local);
        if (docs == null) return m;
        for (Iterator<String> it = docs.keys(); it.hasNext(); ) {
            String k = it.next();
            int slash = k.indexOf('/');
            JSONObject d = docs.optJSONObject(k);
            if (d == null || slash < 0 || outbox.contains(k)) continue;
            if (d.optBoolean("del", false)) m.remove(k);
            else m.put(k, item(k.substring(0, slash), d, k.substring(slash + 1), zone));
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
        Set<String> ks = new HashSet<>(local.keySet());
        ks.addAll(merged.keySet());
        for (String k : ks) {
            String keyL = activeKey(local.get(k)), keyM = activeKey(merged.get(k));
            if (keyL != null && !keyL.equals(keyM)) p.stale.add(notifId(keyL));
            if (keyM == null || keyM.equals(keyL) || notified.contains(keyM)) continue;
            JSONObject e = merged.get(k);
            long s, trig;
            try {
                s = start(e, zone);
                trig = trigger(e, zone);
            } catch (RuntimeException ex) {
                continue;
            }
            if (trig > now) p.alarms.add(new Alarm(e, keyM, trig));
            else if (now < Math.max(s, trig) + LATE_WINDOW) p.now.add(new Alarm(e, keyM, trig));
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

    /** Adresse des requêtes sur les tables de l'équipe. */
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

    static String queryBody(String col, long s, int n, int limit) throws JSONException {
        JSONObject ts = new JSONObject().put("timestampValue", stamp(s, n));
        JSONObject filter = new JSONObject().put("fieldFilter", new JSONObject()
                .put("field", new JSONObject().put("fieldPath", "sv"))
                .put("op", "GREATER_THAN")
                .put("value", ts));
        JSONObject q = new JSONObject()
                .put("from", new JSONArray().put(new JSONObject().put("collectionId", col)))
                .put("where", filter)
                .put("orderBy", new JSONArray().put(new JSONObject()
                        .put("field", new JSONObject().put("fieldPath", "sv"))
                        .put("direction", "ASCENDING")))
                .put("limit", limit);
        return new JSONObject().put("structuredQuery", q).toString();
    }

    /** Documents de la table col (events ou notes) modifiés après l'instant (s, n), par paquets. */
    public static List<Doc> fetchSince(String url, String col, long s, int n, int pageSize, int maxPages) throws Exception {
        List<Doc> all = new ArrayList<>();
        for (int page = 0; page < maxPages; page++) {
            List<Doc> got = parseQuery(post(url, queryBody(col, s, n, pageSize)));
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
