# Agenda équipe – application Android

Agenda d'atelier en application Android (`.apk`) : calendrier du mois, saisie en langage
naturel (« Pose enseigne Martin lundi 14h » va dans l'agenda, « prendre le perfo » va dans
les notes), notes en couleur avec photos, rappels qui sonnent, sauvegardes, et synchronisation entre
plusieurs téléphones.

## Télécharger et installer

Lien direct vers la dernière version :
**https://github.com/russomichael44/Agenda-Pano/releases/latest/download/Agenda-equipe.apk**

1. Ouvre le lien sur le téléphone Android (ou va dans l'onglet **Releases** du dépôt).
2. Ouvre le fichier `Agenda-equipe.apk` téléchargé.
3. Android demande d'autoriser l'installation depuis le navigateur : accepte, puis **Installer**.
4. Au premier lancement, accepte les notifications : c'est ce qui fait sonner les rappels.

Chaque envoi de code sur GitHub fabrique automatiquement une nouvelle version dans **Releases**
(GitHub Actions, fichier `.github/workflows/android.yml`).

## À faire une fois : le secret de signature

Pour qu'une nouvelle version s'installe **par-dessus** l'ancienne sans perdre les données,
toutes les versions doivent être signées avec la même clé. La clé est dans le dépôt
(`android/app/agenda-release.p12`), chiffrée en AES-256 ; elle ne sert à rien sans son mot de passe.
Ce mot de passe se range dans un secret GitHub :

1. Sur GitHub : **Settings** du dépôt > **Secrets and variables** > **Actions** > **New repository secret**.
2. Nom : `ANDROID_KEYSTORE_PASSWORD`
3. Valeur : le mot de passe de signature (donné à la création du projet, à garder précieusement).
4. Onglet **Actions** > ouvre la dernière exécution **APK Android** > **Re-run all jobs** : l'APK de
   cette version est refait avec la bonne signature (les notes de la version l'indiquent).

Sans ce secret, l'APK est quand même produit, mais avec une signature provisoire qui change à
chaque version : il faut alors désinstaller l'ancienne avant d'installer la nouvelle (pense à
exporter une sauvegarde avant). Si le mot de passe est perdu, il faut créer une nouvelle clé.

## Synchroniser plusieurs téléphones

Les téléphones qui ont rejoint le même agenda partagé voient les mêmes tâches, notes et photos,
en direct. Il faut pour cela une base **Firebase** (Google), gratuite, à créer une seule fois
(environ 5 minutes, plus simple depuis un ordinateur).

### 1. Créer la base (une seule fois)

1. Va sur [console.firebase.google.com](https://console.firebase.google.com) avec un compte Google
   et crée un projet (par exemple « agenda-equipe »). Google Analytics n'est pas utile.
2. Dans le menu **Créer** (*Build*) > **Firestore Database** > **Créer une base de données** :
   édition **Standard**, emplacement en Europe (par exemple `europe-west9` Paris),
   **mode production**.
3. Onglet **Règles** de Firestore : remplace tout le texte par le contenu du fichier
   [`firestore.rules`](firestore.rules) de ce dépôt, puis **Publier**.
4. Roue dentée > **Paramètres du projet** > **Vos applications** > icône **`</>`** (Web) :
   donne un nom (par exemple « appli »), sans Firebase Hosting, puis **Enregistrer**.
   Firebase affiche un bloc `const firebaseConfig = { apiKey: "…", … };` : copie-le (si tu es
   sur ordinateur, envoie-le-toi par mail ou WhatsApp pour l'avoir sur le téléphone).

Le plan gratuit (Spark) suffit largement : pas de carte bancaire, et les quotas (50 000 lectures
et 20 000 écritures par jour, 1 Go de données) sont loin d'être atteints. L'appli ne télécharge
que ce qui a changé depuis la dernière fois.

### 2. Dans l'appli

- **Premier téléphone** : Réglages et sauvegardes (roue dentée) > **Synchronisation** > indique
  ton prénom > **Créer l'agenda partagé** > colle le bloc `firebaseConfig` > **Créer et
  synchroniser**. Les tâches et notes déjà présentes partent dans l'agenda partagé, puis
  l'appli propose d'envoyer l'invitation (WhatsApp, SMS, mail…).
- **Autres téléphones** : installe l'appli > Réglages et sauvegardes > **Synchronisation** >
  **Rejoindre avec une invitation** > colle tout le message reçu > **Rejoindre**. Si le
  téléphone avait déjà des tâches, l'appli demande s'il faut les ajouter à l'agenda partagé
  ou les remplacer (une sauvegarde est faite avant).

Ensuite, tout est automatique :

- une modification apparaît sur les autres téléphones en une ou deux secondes ;
- sans réseau, les modifications sont gardées sur le téléphone (le bandeau du haut indique
  « N modifications en attente d'envoi ») et partent dès le retour de la connexion, même si
  l'appli a été fermée entre-temps ;
- chaque téléphone programme les rappels de toutes les tâches de l'équipe ;
- avec le prénom renseigné, les tâches et notes affichent qui les a ajoutées ou modifiées ;
- si deux téléphones modifient la même tâche en même temps, la dernière modification envoyée
  l'emporte (les sauvegardes internes quotidiennes restent disponibles).

**Sécurité** : l'invitation contient un code d'équipe aléatoire de 24 caractères qui sert de
clé. Les règles Firestore interdisent de lister les agendas : sans l'invitation, impossible de
lire ou d'écrire dans l'agenda. Ne l'envoie qu'aux personnes de l'équipe. Si elle a circulé
trop largement, arrête la synchronisation sur tous les téléphones, puis crée un nouvel agenda
partagé (nouveau code) et renvoie l'invitation. La clé `apiKey` de Firebase n'est pas un
secret : elle identifie seulement le projet.

## Fonctionnement

- **Données** : tout est enregistré sur le téléphone, à chaque modification. Une copie complète
  par jour est gardée 15 jours (Réglages et sauvegardes > Sauvegardes internes).
- **Rappels** : de vraies notifications Android, programmées à l'heure de l'alerte choisie
  (à l'heure, 15 min, 30 min, 1 h, 2 h avant, la veille). Elles sonnent même appli fermée et
  après un redémarrage du téléphone. Un bouton « Tester une alerte » est dans les réglages.
- **Calendrier du téléphone** : l'icône téléphone d'une tâche ouvre le calendrier du téléphone
  avec la tâche pré-remplie. Les réglages exportent aussi toutes les tâches à venir en `.ics`.
- **Notes** : titre, texte, couleur, épingle, recherche, photos (appareil photo ou galerie).
  Les photos sont gardées sur le téléphone et partagées si la synchronisation est active.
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
| `android/` | Projet Android (Capacitor 9) ; module natif dans `android/app/src/main/java/com/agendaequipe/app/AgendaNativePlugin.java` |
| `.github/workflows/android.yml` | Compilation de l'APK et publication dans Releases |

Commandes (Node.js 24, JDK 21, Android SDK) :

```bash
npm ci
npm run build              # construit www/
npx cap sync android       # copie www/ dans le projet Android
cd android && ./gradlew assembleRelease
```

Pour essayer l'interface dans un navigateur : `npm run build`, puis servir le dossier `www/`
(les rappels Android et le partage de fichiers ne fonctionnent que dans l'appli).

Pour tester la synchronisation sans projet Firebase : lancer l'émulateur Firestore
(`firebase emulators:start --only firestore --project demo-agenda`, avec `firestore.rules`),
construire avec `AGENDA_EMU=1 npm run build` (l'appli se connecte alors à `127.0.0.1:8080`)
et coller dans l'appli une configuration factice, par exemple
`{ apiKey: "demo", projectId: "demo-agenda", appId: "1:1:web:1" }`. Reconstruire sans
`AGENDA_EMU` avant de publier.
