# Agenda équipe – application Android

Agenda d'atelier en application Android (`.apk`) : calendrier du mois, saisie en langage
naturel (« Pose enseigne Martin lundi 14h » va dans l'agenda, « prendre le perfo » va dans
les notes), notes en couleur avec photos, rappels qui sonnent, sauvegardes.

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

## Fonctionnement

- **Données** : tout est enregistré sur le téléphone, à chaque modification. Une copie complète
  par jour est gardée 15 jours (Réglages et sauvegardes > Sauvegardes internes).
- **Rappels** : de vraies notifications Android, programmées à l'heure de l'alerte choisie
  (à l'heure, 15 min, 30 min, 1 h, 2 h avant, la veille). Elles sonnent même appli fermée et
  après un redémarrage du téléphone. Un bouton « Tester une alerte » est dans les réglages.
- **Calendrier du téléphone** : l'icône téléphone d'une tâche ouvre le calendrier du téléphone
  avec la tâche pré-remplie. Les réglages exportent aussi toutes les tâches à venir en `.ics`.
- **Notes** : titre, texte, couleur, épingle, recherche, photos (appareil photo ou galerie).
  Les photos restent sur le téléphone.
- **Fichier de sauvegarde** : exporte tâches, notes et photos dans un fichier `.json` (Drive,
  mail, WhatsApp…) et le réimporte, par exemple sur un autre téléphone.
- **Saisie libre** : sans connexion, l'appli comprend les phrases simples (jour, date, heure,
  « pour Nadine », « demain », « vendredi 18 »…) et demande le jour ou l'heure s'il manque.
  En option, une clé API Claude (Réglages > IA) permet de comprendre des phrases plus libres ;
  la clé reste sur le téléphone et chaque phrase envoyée est facturée sur le compte API.
- **Partage entre plusieurs téléphones** : chaque téléphone a son propre agenda. Pour passer les
  données d'un téléphone à l'autre, utiliser le fichier de sauvegarde. Une synchronisation en
  temps réel demanderait un serveur (par exemple Firebase).

## Pour les développeurs

Structure :

| Chemin | Rôle |
| --- | --- |
| `www/index.html` | Interface (HTML + CSS) |
| `src/app.js` | Logique de l'appli (agenda, notes, rappels, sauvegardes, IA facultative) |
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
