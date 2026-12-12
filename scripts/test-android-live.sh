#!/usr/bin/env bash
# Essai de bout en bout des alertes en direct sur un émulateur Android (lancé par GitHub Actions).
# Une tâche, un rappel de note et une tâche en retard sont ajoutés dans l'émulateur Firestore pendant
# que l'appli est fermée et le téléphone en veille profonde : leurs alertes doivent s'afficher.
set -uo pipefail
PKG=com.agendaequipe.app
APK=android/app/build/outputs/apk/debug/app-debug.apk
CODE=essaiessaiessaiessai0123   # 24 caractères, comme un vrai code d'équipe
DB="http://127.0.0.1:8080/v1/projects/demo-agenda/databases/(default)/documents"
FAIL=0
ADB=$(type -P adb)
# chaque commande adb a une durée maximale : un émulateur déconnecté ne bloque pas l'essai
adb() { timeout 90 "$ADB" "$@"; }
ok() { echo "OK   $*"; }
ko() { echo "ÉCHEC $*"; FAIL=1; }
log() { adb logcat -d -s AgendaFond:* | tail -n 40; }

adb reverse tcp:8080 tcp:8080
adb install -r -g "$APK" || exit 1

# synchronisation réglée vers l'émulateur Firestore (comme si l'équipe avait été rejointe)
SYNC='{"cfg":{"projectId":"demo-agenda","apiKey":"essai","appId":"1:1:web:1","emu":"127.0.0.1:8080"},"code":"'$CODE'","last":{}}'
printf "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name=\"agendaEquipe.sync\">%s</string>\n</map>\n" "$SYNC" > /tmp/cs.xml
adb shell "run-as $PKG sh -c 'mkdir -p shared_prefs && cat > shared_prefs/CapacitorStorage.xml'" < /tmp/cs.xml
adb shell "run-as $PKG cat shared_prefs/CapacitorStorage.xml" | head -3

adb logcat -c
adb shell am start -W -n $PKG/.MainActivity
sleep 25
if adb shell dumpsys activity services $PKG/.LiveSyncService | grep -q "isForeground=true"; then ok "service en direct démarré au premier plan"; else ko "service en direct absent"; adb shell dumpsys activity services $PKG | head -40; fi
adb logcat -d -s AgendaFond:* | grep -q "connexion en direct ouverte" && ok "connexion ouverte" || ko "connexion non ouverte"

s() { echo "{\"stringValue\":\"$1\"}"; }
write() {   # $1 = chemin du document, $2 = champs JSON ; « sv » posé par le serveur, comme l'appli
  curl -sS -X POST -H 'Authorization: Bearer owner' -H 'Content-Type: application/json' "$DB:commit" -d '{"writes":[{"update":{"name":"projects/demo-agenda/databases/(default)/documents/equipes/'$CODE'/'"$1"'","fields":'"$2"'},"updateTransforms":[{"fieldPath":"sv","setToServerValue":"REQUEST_TIME"}]}]}' > /dev/null || ko "écriture $1"
}

# appli ouverte : elle reçoit une tâche et avance son point de départ (« last »), ce que le
# service en direct doit suivre pour les nouveautés suivantes
write events/t0 '{"titre":'"$(s 'Reçue appli ouverte')"',"date":'"$(s 2030-01-02)"',"heure":'"$(s '10:00')"',"rappel":{"integerValue":"30"},"qui":'"$(s '')"',"note":'"$(s '')"',"fait":{"booleanValue":false}}'
sleep 10
if adb shell "run-as $PKG cat shared_prefs/CapacitorStorage.xml" | grep -q '&quot;last&quot;:{&quot;events'; then ok "l'appli ouverte a reçu la tâche (point de départ avancé)"; else ko "l'appli ouverte n'a rien reçu"; adb shell "run-as $PKG cat shared_prefs/CapacitorStorage.xml" | grep -o 'last[^}]*}' | head -3; fi

# appli fermée : écran de l'appli détruit en la quittant (comme quand on la retire des applis
# récentes), seul le service reste ; puis veille profonde
adb shell settings put global always_finish_activities 1
adb shell input keyevent KEYCODE_HOME
sleep 5
if adb shell dumpsys activity activities | grep -E "Hist #|mResumedActivity|mFocusedApp" | grep -q "$PKG"; then ko "l'écran de l'appli est encore là"; adb shell dumpsys activity activities | grep -n "$PKG" | head; else ok "appli fermée (écran détruit)"; fi

# Android arrête l'appli (manque de mémoire) : le service doit revenir seul, sans l'appli
PID=$(adb shell pidof $PKG | tr -d '\r')
adb shell "run-as $PKG kill -9 $PID" || true
BACK=0
for i in $(seq 1 24); do
  sleep 5
  NP=$(adb shell pidof $PKG | tr -d '\r')
  if [ -n "$NP" ] && [ "$NP" != "$PID" ] && adb shell dumpsys activity services $PKG/.LiveSyncService | grep -q "isForeground=true"; then BACK=1; break; fi
done
[ $BACK = 1 ] && ok "service relancé seul après arrêt de l'appli ($((i * 5)) s)" || ko "service non relancé après arrêt de l'appli"
for i in $(seq 1 12); do adb logcat -d -s AgendaFond:* | grep "connexion en direct ouverte" | grep -qv " $PID " && break; sleep 5; done
adb shell dumpsys battery unplug
adb shell dumpsys deviceidle force-idle
adb shell dumpsys deviceidle get deep

# heures côté téléphone
TZD=$(adb shell getprop persist.sys.timezone | tr -d '\r'); TZD=${TZD:-UTC}
NOW=$(adb shell date +%s | tr -d '\r')
at() { TZ=$TZD date -d @"$1" +"$2"; }
AL=$((NOW + 150)); ST=$((AL + 600)); LATE=$((NOW - 300)); LST=$((NOW + 1800))
ALERTE="$(at $AL %Y-%m-%d)T$(at $AL %H:%M)"
echo "téléphone : $(at $NOW '%F %T') ($TZD) ; alerte à $ALERTE"

write events/t1 '{"titre":'"$(s 'Essai en direct')"',"date":'"$(s "$(at $ST %Y-%m-%d)")"',"heure":'"$(s "$(at $ST %H:%M)")"',"rappel":{"integerValue":"0"},"alerte":'"$(s "$ALERTE")"',"qui":'"$(s Paul)"',"note":'"$(s '')"',"fait":{"booleanValue":false}}'
write notes/n1 '{"titre":'"$(s 'Note en direct')"',"texte":'"$(s 'Commander vinyle')"',"rDate":'"$(s "$(at $AL %Y-%m-%d)")"',"rHeure":'"$(s "$(at $AL %H:%M)")"',"couleur":{"integerValue":"0"}}'
write events/t2 '{"titre":'"$(s 'Essai en retard')"',"date":'"$(s "$(at $LST %Y-%m-%d)")"',"heure":'"$(s "$(at $LST %H:%M)")"',"rappel":{"integerValue":"0"},"alerte":'"$(s "$(at $LATE %Y-%m-%d)T$(at $LATE %H:%M)")"',"qui":'"$(s '')"',"note":'"$(s '')"',"fait":{"booleanValue":false}}'

sleep 20
adb shell dumpsys deviceidle get deep
adb logcat -d -s AgendaFond:* | grep -q "reçu en direct" && ok "nouveautés reçues en direct pendant la veille" || ko "rien reçu en direct"
notif() { adb shell dumpsys notification --noredact | grep -c "$1" || true; }
[ "$(notif 'Essai en retard')" -gt 0 ] && ok "alerte en retard affichée tout de suite" || ko "alerte en retard absente"
ALM=$(adb shell dumpsys alarm)
NR=$(echo "$ALM" | grep -cE 'tag=.walarm.:com.agendaequipe.app.RAPPEL')
echo "alarmes : $NR ligne(s) RAPPEL du service, $(echo "$ALM" | grep -cE 'tag=.walarm.:com.agendaequipe.app.CONTROLE') CONTROLE, $(echo "$ALM" | grep -cE 'tag=.*TimedNotificationPublisher') de l'appli"
[ "$NR" -ge 2 ] && ok "alertes programmées par le service, sans l'appli (tâche + note)" || { ko "alertes non programmées par le service"; echo "$ALM" | grep -B3 -A3 "$PKG" | head -60; }

# attendre l'heure de l'alerte (+ marge)
WAIT=$((AL - $(adb shell date +%s | tr -d '\r') + 40)); [ $WAIT -gt 0 ] && sleep $WAIT
adb shell dumpsys deviceidle get deep
[ "$(notif 'Essai en direct')" -gt 0 ] && ok "alerte de la tâche à l'heure choisie" || ko "alerte de la tâche absente"
[ "$(notif 'Note en direct')" -gt 0 ] && ok "alerte du rappel de note" || ko "alerte du rappel de note absente"

echo "--- journal"; log
adb shell dumpsys notification --noredact | grep -E "pkg=$PKG|android.title=" | head -20
exit $FAIL
