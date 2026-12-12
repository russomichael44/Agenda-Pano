# Agenda équipe – application Android et Windows

Agenda d'atelier pour téléphone Android (`.apk`) et PC Windows (`.exe`) : calendrier du mois,
saisie en langage naturel dans l'agenda (« Pose enseigne Martin lundi 14h » ; s'il manque le jour
ou l'heure, l'appli les demande), notes séparées en couleur avec photos, rappels qui sonnent, sauvegardes, et
synchronisation entre plusieurs téléphones et PC.

## Télécharger et installer sur un téléphone Android

Lien direct vers la dernière version :
**https://github.com/russomichael44/Agenda-Pano/releases/latest/download/Agenda-equipe.apk**

1. Ouvre le lien sur le téléphone Android (ou va dans l'onglet **Releases** du dépôt).
2. Ouvre le fichier `Agenda-equipe.apk` téléchargé.
3. Android demande d'autoriser l'installation depuis le navigateur : accepte, puis **Installer**.
4. Au premier lancement, accepte les notifications : c'est ce qui fait sonner les rappels.

## Télécharger et installer sur un PC Windows

Lien direct vers la dernière version :
**https://github.com/russomichael44/Agenda-Pano/releases/latest/download/Agenda-equipe-Setup.exe**

1. Ouvre le lien sur le PC (Windows 10 ou 11). Si le navigateur signale un fichier peu
   téléchargé, choisis **Conserver**.
2. Ouvre `Agenda-equipe-Setup.exe`. L'appli n'étant pas signée par un éditeur payant, Windows
   peut afficher « Windows a protégé votre ordinateur » : clique sur **Informations
   complémentaires**, puis **Exécuter quand même**.
3. L'agenda s'installe (sans droits administrateur), crée une icône sur le bureau et s'ouvre.

Sur le PC :

- **Rappels** : un petit message s'affiche en bas à droite de l'écran, par-dessus les autres
  fenêtres (même en plein écran), avec un bip. Il reste jusqu'à ce qu'on réponde : « C'est
  fait », « Dans 10 min » ou « OK, vu » ; un clic sur le texte ouvre l'agenda au bon jour. Il ne
  dépend pas du mode « Ne pas déranger » de Windows. Fermer la fenêtre ne quitte pas l'agenda : il reste dans la zone de notification, près de l'horloge, pour continuer
  à prévenir. Pour le quitter vraiment : clic droit sur son icône > **Quitter**.
- **Démarrage** : l'agenda s'ouvre (discrètement) avec Windows ; décochable dans Réglages et
  sauvegardes > Alertes.
- **Mises à jour** : chaque nouvelle version est téléchargée toute seule et proposée par une
  notification ; elle s'installe au redémarrage de l'agenda. Rien à désinstaller, les données
  restent.
- **Synchronisation** : le PC rejoint l'agenda partagé comme un téléphone (voir plus bas) ; clic
  droit > **Coller** dans le champ de l'invitation.
- Les données sont dans le profil Windows (`%APPDATA%\Agenda équipe`) ; désinstaller l'appli
  (Paramètres > Applications) ne les efface pas.

Chaque envoi de code sur GitHub fabrique automatiquement une nouvelle version (APK et
installateur Windows) dans **Releases** (GitHub Actions, fichier `.github/workflows/android.yml`).

## À faire une fois : le secret de signature

Pour qu'une nouvelle version s'installe **par-dessus** l'ancienne sans perdre les données,
toutes les versions doivent être signées avec la même clé. La clé est dans le dépôt
(`android/app/agenda-release.p12`), chiffrée en AES-256 ; elle ne sert à rien sans son mot de passe.
Ce mot de passe se range dans un secret GitHub :

1. Sur GitHub : **Settings** du dépôt > **Secrets and variables** > **Actions** > **New repository secret**.
2. Nom : `ANDROID_KEYSTORE_PASSWORD`
3. Valeur : le mot de passe de signature (donné à la création du projet, à garder précieusement).
4. Onglet **Actions** > ouvre la dernière exécution > **Re-run all jobs** : l'APK de cette
   version est refait avec la bonne signature (les notes de la version l'indiquent).

Sans ce secret, l'APK est quand même produit, mais avec une signature provisoire qui change à
chaque version : il faut alors désinstaller l'ancienne avant d'installer la nouvelle (pense à
exporter une sauvegarde avant). Si le mot de passe est perdu, il faut créer une nouvelle clé.

## Synchroniser plusieurs téléphones

Les téléphones et PC qui ont rejoint le même agenda partagé voient les mêmes tâches, notes et
photos, en direct. Les données passent par une base **Firebase** (Google), gratuite : celle de
l'équipe (projet `agenda-428dd`) est déjà créée et intégrée à l'appli
([`src/firebase-config.js`](src/firebase-config.js)).

### 1. À faire une fois : publier les règles de sécurité

Sans ces règles, la base est en « mode test » : ouverte à tous, et Firebase la bloque au bout
de 30 jours. L'appli affiche « base non protégée » tant que ce n'est pas fait.

1. Ouvre [les règles de la base](https://console.firebase.google.com/project/agenda-428dd/firestore/rules)
   (connecté avec le compte Google qui a créé le projet).
2. Remplace tout le texte par celui-ci, puis **Publier** :

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /equipes/{equipe}/{collection}/{id} {
         allow read, write: if equipe.size() >= 24
           && collection in ['events', 'notes', 'photos', 'meta'];
       }
     }
   }
   ```

   (Même texte que le fichier [`firestore.rules`](firestore.rules).)

Le plan gratuit (Spark) suffit largement : pas de carte bancaire, et les quotas (50 000 lectures
et 20 000 écritures par jour, 1 Go de données) sont loin d'être atteints. L'appli ne télécharge
que ce qui a changé depuis la dernière fois.

### 2. Dans l'appli

- **Premier appareil** : Réglages et sauvegardes (roue dentée) > **Synchronisation** > indique
  ton prénom > **Créer l'agenda partagé** > **Créer et synchroniser**. Rien à coller. Les tâches
  et notes déjà présentes partent dans l'agenda partagé, puis l'appli propose d'envoyer
  l'invitation (WhatsApp, SMS, mail… ; sur PC elle est copiée, à coller dans un message).
- **Autres téléphones et PC** : installe l'appli > Réglages et sauvegardes > **Synchronisation** >
  **Rejoindre** > colle tout le message reçu, **ou tape le code d'équipe** (24 caractères, affiché
  dans la Synchronisation du premier appareil) > **Rejoindre**. Si l'appareil avait déjà des
  tâches, l'appli demande s'il faut les ajouter à l'agenda partagé ou les remplacer (une
  sauvegarde est faite avant).

**Une autre équipe avec sa propre base ?** Créer un projet sur
[console.firebase.google.com](https://console.firebase.google.com), puis **Firestore Database** >
**Créer une base de données** (édition Standard, Europe, mode production), publier les règles
ci-dessus, et ajouter une application Web (`</>`) dans les paramètres du projet. Dans l'appli :
**Créer l'agenda partagé** > « Utiliser une autre base Firebase » > coller le bloc
`firebaseConfig` > **Créer et synchroniser**.

Ensuite, tout est automatique :

- une modification apparaît sur les autres téléphones en une ou deux secondes ;
- sans réseau, les modifications sont gardées sur le téléphone (le bandeau du haut indique
  « N modifications en attente d'envoi ») et partent dès le retour de la connexion, même si
  l'appli a été fermée entre-temps ;
- **chaque appareil sonne pour toutes les tâches et tous les rappels de notes de l'équipe**,
  quel que soit l'appareil où ils ont été ajoutés :
  - PC : dès que la tâche arrive (l'agenda tourne en permanence dans la zone de notification
    et démarre avec Windows) ;
  - téléphone, appli ouverte ou en arrière-plan : dès que la tâche arrive ;
  - téléphone, appli fermée (même téléphone en veille) : une connexion en direct reste ouverte
    avec la base, signalée par une notification discrète « Alertes de l'équipe actives » ; la
    tâche arrive en quelques secondes et son alerte est programmée tout de suite. Si la connexion
    a été coupée (pas de réseau, téléphone redémarré…), un contrôle toutes les 15 minutes la
    relance et rattrape ce qui a été manqué ; une tâche apprise après l'heure de son alerte sonne
    tout de suite (jusqu'à 2 h après son début). Une tâche supprimée, faite ou déplacée sur un
    autre appareil ne sonne plus à l'ancienne heure. Pour que la connexion ne soit pas coupée par
    l'économie de batterie, touche « Autoriser en arrière-plan » (Réglages et sauvegardes >
    Alertes) et accepte. La notification discrète peut être masquée (appui long dessus >
    désactiver « Alertes de l'équipe en direct ») : les alertes continuent ;
- une tâche marquée « C'est fait » (ou un rappel de note réglé) sur un appareil ne sonne plus
  sur les autres, et son alerte se ferme si elle était affichée ;
- avec le prénom renseigné, les tâches et notes affichent qui les a ajoutées ou modifiées ;
- si deux téléphones modifient la même tâche en même temps, la dernière modification envoyée
  l'emporte (les sauvegardes internes quotidiennes restent disponibles).

**Sécurité** : l'invitation contient un code d'équipe aléatoire de 24 caractères qui sert de
clé (c'est aussi le code à taper pour rejoindre). Les règles Firestore interdisent de lister les agendas : sans l'invitation, impossible de
lire ou d'écrire dans l'agenda. Ne l'envoie qu'aux personnes de l'équipe. Si elle a circulé
trop largement, arrête la synchronisation sur tous les téléphones, puis crée un nouvel agenda
partagé (nouveau code) et renvoie l'invitation. La clé `apiKey` de Firebase n'est pas un
secret : elle identifie seulement le projet.

## Fonctionnement

- **Données** : tout est enregistré sur le téléphone, à chaque modification. Une copie complète
  par jour est gardée 15 jours (Réglages et sauvegardes > Sauvegardes internes).
- **Rappels** : de vraies notifications Android, programmées à l'heure de l'alerte choisie
  (à l'heure, 15 min, 30 min, 1 h, 2 h avant, la veille, ou « À une heure précise… »). Elles sonnent, vibrent et s'affichent
  en bandeau en haut de l'écran, même appli fermée et après un redémarrage du téléphone. Un
  bouton « Tester une alerte » est dans les réglages. Certaines marques (Xiaomi, Huawei, Oppo…)
  bloquent ce bandeau pour les applis installées hors Play Store : l'appli le signale, et le
  bouton « Réglages d'affichage » (Réglages et sauvegardes > Alertes) ouvre directement le bon
  écran, où activer « Afficher en pop-up », « Notifications flottantes » ou « Bannières ».
- **Alerte à une heure précise** : dans « Modifier la tâche », Alerte > « À une heure précise… »
  fait apparaître « Jour de l'alerte » et « Heure de l'alerte », pré-remplis avec l'alerte d'avant.
  On choisit le moment exact, avant ou après le début (par ex. 14 h pour une tâche « toute la
  journée », ou la veille à 18 h). Changer le jour de la tâche décale l'alerte d'autant. Elle sonne
  sur tous les appareils (téléphone et PC) et est reprise dans l'export `.ics`. Les appareils
  pas encore à jour sonnent à la même heure (ou au début de la tâche si l'alerte est après).
- **Calendrier du téléphone** : l'icône téléphone d'une tâche ouvre le calendrier du téléphone
  avec la tâche pré-remplie. Les réglages exportent aussi toutes les tâches à venir en `.ics`.
- **Notes** : titre, texte, couleur, épingle, recherche, photos (appareil photo ou galerie).
  Les photos sont gardées sur le téléphone et partagées si la synchronisation est active.
- **Rappels de notes** : dans une note, « Rappel (facultatif) » avec une date et une heure (8 h
  si aucune heure). À l'heure dite, la note sonne comme une tâche : bandeau en haut de l'écran
  sur Android, petite fenêtre « Rappel de note » en bas à droite sur PC. « C'est fait » retire le
  rappel (sur tous les appareils), « Dans 10 min » le repousse, et toucher l'alerte ouvre la note.
  Une pastille sur la note indique son rappel, et les prochains rappels de notes apparaissent
  dans « À venir ». Mets tous les appareils à jour : une ancienne version qui modifie la note
  effacerait son rappel.
- **Fichier de sauvegarde** : exporte tâches, notes et photos dans un fichier `.json` (Drive,
  mail, WhatsApp…) et le réimporte, par exemple sur un autre téléphone.
- **Saisie libre** : sans connexion, l'appli comprend les phrases simples (jour, date, heure,
  « pour Nadine », « demain », « vendredi 18 »…) et demande le jour ou l'heure s'il manque.
  En option, une clé API Claude (Réglages > IA) permet de comprendre des phrases plus libres ;
  la clé reste sur le téléphone et chaque phrase envoyée est facturée sur le compte API.
- **Plusieurs téléphones** : voir « Synchroniser plusieurs téléphones » plus haut. Sans
  synchronisation, chaque téléphone a son propre agenda.

## Pour les développeurs

Structure :

| Chemin | Rôle |
| --- | --- |
| `www/index.html` | Interface (HTML + CSS) |
| `src/app.js` | Logique de l'appli (agenda, notes, rappels, sauvegardes, synchronisation Firestore, IA facultative) |
| `firestore.rules` | Règles de sécurité à publier dans la base Firestore |
| `scripts/build.mjs` | Produit `www/app.js` (esbuild) et copie les polices dans `www/fonts` |
| `scripts/make_icons.py` | Refait l'icône, l'écran de démarrage et le son des rappels |
| `android/` | Projet Android (Capacitor 9) ; module natif dans `android/app/src/main/java/com/agendaequipe/app/` : `AgendaNativePlugin.java` (calendrier, réglages), `LiveSyncService.java` (connexion en direct à la base, appli fermée), `BackgroundSync.java` + `AgendaPlan.java` (rattrapage et alertes des tâches ajoutées ailleurs), `SyncJobService.java`, `ReminderReceiver.java` ; essai automatique sur émulateur : `scripts/test-android-live.sh` (workflow « Essai des alertes Android ») |
| `desktop/` | Application Windows (Electron) : `main.cjs` (fenêtre, zone de notification, notifications, mises à jour), `preload.cjs`, configuration de l'installateur dans `package.json` |
| `.github/workflows/android.yml` | Compilation de l'APK et de l'installateur Windows, publication dans Releases |

Commandes (Node.js 24, JDK 21, Android SDK) :

```bash
npm ci
npm run build              # construit www/
npx cap sync android       # copie www/ dans le projet Android
cd android && ./gradlew assembleRelease
```

Application Windows (après `npm run build` à la racine) :

```bash
cd desktop
npm ci
npm start                  # lance l'appli sur l'ordinateur (développement)
npm run dist               # fabrique dist/Agenda-equipe-Setup.exe (sous Windows)
```

Pour essayer l'interface dans un navigateur : `npm run build`, puis servir le dossier `www/`
(les rappels Android et le partage de fichiers ne fonctionnent que dans l'appli).

Pour tester la synchronisation sans projet Firebase : lancer l'émulateur Firestore
(`firebase emulators:start --only firestore --project demo-agenda`, avec `firestore.rules`),
construire avec `AGENDA_EMU=1 npm run build` (l'appli se connecte alors à `127.0.0.1:8080`)
et coller dans l'appli une configuration factice, par exemple
`{ apiKey: "demo", projectId: "demo-agenda", appId: "1:1:web:1" }`. Reconstruire sans
`AGENDA_EMU` avant de publier.
