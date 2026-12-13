# 🎧 Mes podcasts de révision

Une appli web toute simple : on dépose des documents (PDF, Word .docx, texte) et ils sont lus
**à la suite**, comme un long podcast, avec une voix française.

Lien de l'appli : https://chamoxu.github.io/podcasts-maman/

- **100 % gratuit, rien à régler** : la voix par défaut est une voix neuronale libre
  ([Piper](https://github.com/rhasspy/piper), voix « siwis ») calculée directement sur le téléphone.
  Au premier lancement, elle se télécharge une seule fois (environ 90 Mo, mieux en Wi-Fi).
- Tout est enregistré **sur l'appareil** : documents, et l'endroit où on s'est arrêté.
- La voix est préparée au fur et à mesure de l'écoute (plusieurs minutes d'avance), donc on peut
  commencer à écouter tout de suite, même avec 1000 pages.
- Vitesse réglable (0,9× à 1,5×), retour/avance de 30 s, commandes sur l'écran verrouillé.

## Option : voix Google (encore plus naturelle)

Dans ⚙️ Réglages on peut choisir « Voix Google » (Chirp 3 HD). Gratuit jusqu'à 1 million de caractères
par mois (≈ 400 pages), mais il faut créer une clé sur Google Cloud avec une carte bancaire :

1. https://console.cloud.google.com → créer un projet → activer la facturation (et un budget de 1 € pour être prévenu).
2. Activer https://console.cloud.google.com/apis/library/texttospeech.googleapis.com
3. *API et services → Identifiants → Créer des identifiants → Clé API*, puis la restreindre :
   sites web `https://chamoxu.github.io/*` et API « Cloud Text-to-Speech API » uniquement.
4. Ouvrir `https://chamoxu.github.io/podcasts-maman/#cle=TA_CLE` sur le téléphone (la clé est enregistrée et la voix Google choisie).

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
(copiés dans `vendor/`), stockage IndexedDB. Voix gratuite : Piper exécuté avec
[onnxruntime-web](https://onnxruntime.ai/) et [piper-wasm](https://www.npmjs.com/package/@diffusionstudio/piper-wasm)
dans un Web Worker (`tts-worker.js`). Le modèle `voix/fr_FR-siwis-medium.onnx` vient du projet Piper,
entraîné sur le corpus SIWIS (Université d'Édimbourg, licence CC-BY 4.0). Option : API REST Google Cloud TTS.
