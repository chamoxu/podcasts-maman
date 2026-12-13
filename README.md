# 🎧 Mes podcasts de révision

Une appli web toute simple : on dépose des documents (PDF, Word .docx, texte) et ils sont lus
**à la suite**, comme un long podcast, avec une voix française naturelle (Google « Chirp 3 HD »).

- Tout est enregistré **sur l'appareil** (téléphone ou ordinateur) : documents, sons déjà préparés, et l'endroit où on s'est arrêté.
- La voix est préparée au fur et à mesure de l'écoute (quelques minutes d'avance), donc on peut commencer à écouter tout de suite, même avec 1000 pages.
- Vitesse réglable (0,9× à 1,5×), retour/avance de 30 s, commandes sur l'écran verrouillé.
- Aucune clé ni mot de passe n'est stocké dans ce dépôt.

Lien de l'appli : https://chamoxu.github.io/podcasts-maman/

## Réglage à faire une seule fois : la clé Google (≈ 10 minutes)

La voix vient de Google Cloud Text-to-Speech. **Gratuit jusqu'à 1 million de caractères par mois**
(≈ 400 pages par mois). Au-delà : 30 $ par million de caractères. 1000 pages en 5 mois ≈ 500 000
caractères par mois, donc normalement **0 €**.

1. Va sur https://console.cloud.google.com et connecte-toi avec un compte Google.
2. Crée un projet (ex. « podcasts-maman »).
3. Active la facturation (une carte est demandée, mais on reste dans la partie gratuite).
   Conseil : *Facturation → Budgets et alertes* → crée un budget de 1 € pour être prévenu par mail.
4. Active l'API : https://console.cloud.google.com/apis/library/texttospeech.googleapis.com → **Activer**.
5. *API et services → Identifiants → Créer des identifiants → Clé API*.
6. Clique sur la clé pour la **restreindre** (important, car elle sera utilisée dans le navigateur) :
   - *Restrictions relatives aux applications* → **Sites web** → ajoute `https://chamoxu.github.io/*`
   - *Restrictions relatives aux API* → **Restreindre la clé** → coche **Cloud Text-to-Speech API**
   - Enregistre.
7. Envoie à maman ce lien (en remplaçant `TA_CLE` par la clé, qui commence par `AIza`) :

   `https://chamoxu.github.io/podcasts-maman/#cle=TA_CLE`

   En l'ouvrant une fois, la clé est enregistrée dans son téléphone et disparaît de l'adresse.
   (On peut aussi la coller dans ⚙️ Réglages.)

## Conseils pour maman

- Sur iPhone : ouvrir le lien dans **Safari** → bouton Partager → **Sur l'écran d'accueil**.
  Sur Android : menu ⋮ de Chrome → **Ajouter à l'écran d'accueil**.
  Ça fait une vraie icône, et ça protège mieux les documents enregistrés.
- Toujours utiliser le même appareil et le même navigateur (les documents sont rangés dedans).
- Les PDF qui sont des **scans/photos** ne contiennent pas de texte : l'appli le signale.
- Les anciens fichiers Word **.doc** : les réenregistrer en .docx ou en PDF.

## Technique

Site statique (GitHub Pages), sans serveur ni compilation. Extraction du texte dans le navigateur
avec [pdf.js](https://mozilla.github.io/pdf.js/) et [mammoth](https://github.com/mwilliamson/mammoth.js)
(copiés dans `vendor/`), stockage IndexedDB, synthèse vocale via l'API REST Google Cloud TTS.
