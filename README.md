# Full Impact — firmware et site mis à jour

## Livrables et installation

- `FullImpact_ESP32_updated.cpp` : firmware complet, destiné à **Arduino-ESP32 2.0.17**, bibliothèque BLE Bluedroid fournie avec ce cœur. `Arduino.h` et les déclarations nécessaires sont incluses. L’API timers 2.x est conservée ; un message de compilation explicite empêche son utilisation accidentelle avec le cœur 3.x.
- `FullImpact_Web_updated.zip` : décompresser le contenu directement à la racine du dépôt web existant, puis publier sur son hébergement HTTPS habituel. Aucun outil de construction ni CDN n’est nécessaire.
- Dans Arduino IDE : créer un sketch vide `FullImpact_ESP32`, conserver son fichier `.ino` vide et ajouter le `.cpp` à côté. Ne pas y conserver l’ancien `.ino` (cela doublerait `setup()`/`loop()`). Avec PlatformIO : placer le `.cpp` dans `src/`, sélectionner la carte réelle et un environnement fournissant le cœur 2.0.17.
- Les broches originales sont inchangées : LED 25, signaux 33/34, CS 10, I²C 8/9, indicateurs 6/7. **Le modèle exact de carte n’est pas fourni. Vérifier son brochage avant téléversement** : ces numéros ne conviennent pas à toutes les variantes ESP32 (notamment broches flash et entrées sans pull-up). Le firmware utilise trois timers matériels, dont le timer numéro 3 pour le MPU.
- Garder le capteur immobile pendant la calibration au démarrage. Les interruptions d’impact ne sont activées qu’après calibration et initialisation.
- Après remplacement du site, fermer tous ses onglets/fenêtres PWA et le rouvrir pour activer le nouveau service worker sans interrompre une séance ouverte.

## Analyse de l’existant

Le ZIP contenait six fichiers : `index.html` (HTML, CSS et tout le JavaScript), `manifest.webmanifest`, `sw.js`, deux PNG et un README vide. Aucun asset distant ni bibliothèque graphique. Les deux PNG mesuraient 403 × 305, contrairement aux déclarations 192 × 192 et 512 × 512 ; le nom `icon-192 .png` ne correspondait ni au manifest ni au cache.

L’ancien navigateur lisait quatre caractéristiques séquentiellement toutes les 500 ms : un impact pouvait écraser le précédent, et les valeurs lues pouvaient provenir de coups différents. Sa moyenne ne comptait qu’un échantillon par changement de compteur, sa cadence provenait du contact et son temps de séance affichait l’intervalle. Batterie et RSSI étaient décoratifs.

Dans le firmware, les caractéristiques sont des `float32` little-endian, y compris le compteur. `limp` est le contact tronqué en millisecondes ; `duree` est un intervalle entre débuts d’impacts tronqué au centième de seconde, pas la durée d’une séance. Le premier intervalle ancien pouvait inclure le temps de démarrage. Le traitement dépendait de la connexion et plusieurs animations/sorties série le bloquaient. L’état ISR pouvait être écrasé ; la vitesse n’était pas nécessairement finalisée lors du calcul.

## Modifications

### Arduino

Les tables, interpolations, broches, lecture SPI, configuration du MPU6500, filtres et seuils de vitesse sont conservés. Les débuts/fins sont horodatés dans une file ISR de 64 cases (63 utilisables). Une tâche d’acquisition traite les transitions, l’ADC nominalement à 1 kHz et le MPU à 500 Hz ; la transmission BLE est séparée. Le timer 0 fournit une horloge monotone, le timer 1 réveille l’acquisition, le timer 3 cadence le MPU. L’alternance des anciens timers 0/2 est remplacée par la différence des horodatages de début, sans modifier l’unité historique.

À la fin : arrêter l’acquisition du coup → finaliser **sa** vitesse → interpoler la force → calculer contact/intervalle → puissance → énergie → encoder le résultat → l’inscrire au journal. La vitesse finale ne dépend plus d’un prochain tick ni d’une prochaine lecture I²C réussie. Les données absentes/invalides sont représentées par NaN (affichées « — »), jamais par la vitesse précédente. Une absence de fin pendant 10 s abandonne l’acquisition et incrémente le diagnostic. Les fronts incohérents et le débordement de file sont également signalés.

Les clignotements de séance sont non bloquants ; la mesure continue sans connexion. La calibration initiale reste bloquante. L’historique circulaire conserve **512 résultats en RAM**, même déconnecté. Les interruptions n’effectuent ni SPI, ni I²C, ni calcul flottant, ni BLE.

### BLE et fiabilité

Tous les UUID existants et les valeurs scalaires historiques restent accessibles. Le service PAO réserve 40 handles, suffisants pour les ajouts et le descripteur CCCD 0x2902. Deux UUID sont ajoutés : `IMPACT_EVENT` et `IMPACT_SYNC`.

Le navigateur s’abonne aux notifications puis demande les impacts postérieurs à son dernier numéro contigu. Les fragments sont réassemblés avant toute utilisation ; les impacts complets sont ordonnés et dédupliqués. Une vérification du statut toutes les 2 s redemande les résultats manquants, y compris si la dernière notification de la série a été perdue. Ce contrôle ne construit jamais un impact à partir de lectures scalaires.

Une reconnexion réabonne les notifications et reprend au dernier numéro reçu ; l’historique local n’est pas effacé. Un identifiant de démarrage distingue une remise à zéro du compteur ESP32. Une perte définitive par écrasement du tampon, un redémarrage ou une anomalie d’acquisition produit un message visible.

**Limite réelle : aucun système ne peut garantir zéro perte sans borne.** Les 512 résultats protègent les interruptions de liaison tant qu’ils ne sont pas écrasés et que l’ESP32 ne redémarre pas. Une file ISR saturée, un contact plus court que l’échantillonnage, un capteur défaillant ou une cadence dépassant le débit radio ne sont pas réparables par le navigateur. Le code signale les anomalies détectées ; la cadence maximale et la fidélité des mesures nécessitent un essai matériel. Un seul navigateur/central à la fois est prévu.

### Site

Les couleurs, polices, cartes, logo CSS, rayons et navigation noir/orange sont conservés. Ajouts : force, vitesse, puissance, énergie du dernier coup ; contact, intervalle et numéro ; bouton « Nouvelle séance » ; graphiques SVG Force/Vitesse/Puissance (les 200 derniers coups, historique statistique entier conservé).

Le bilan affiche nombre de coups, durée réelle, dernières/moyennes/maxima de force, vitesse et puissance, dernière énergie et somme des énergies valides. Cadence = nombre de coups × 60 000 / durée réelle en ms, affichée seulement après 5 s. Les valeurs manquantes sont exclues des agrégats, avec avertissement. La durée inclut les pauses et déconnexions et continue tant que la séance est ouverte.

Une séance débute automatiquement à la première connexion moderne ; une nouvelle séance établit une frontière de compteur et d’horodatage côté appareil. Les anciens coups et les coups commencés avant cette frontière ne sont pas réintroduits par une notification tardive. Chaque entrée contient index local, numéro ESP32, horodatage local de réception, appareil, identifiant de démarrage, horodatage appareil et toutes les mesures. Les données résident dans l’onglet : elles survivent aux déconnexions, pas au rechargement/à sa fermeture. La comparaison de frontière temporelle est prévue pour des séances de moins de 24,8 jours.

Avec un ancien firmware, le site affiche les valeurs scalaires disponibles, indique explicitement ce mode et ne fabrique pas de statistiques prétendument exhaustives. Les mesures batterie/RSSI non disponibles sont indiquées comme telles. Icônes corrigées et redimensionnées avec marges noires, sans déformation du visuel ; manifest `purpose: any` ; cache local versionné, chemins vérifiés, suppression limitée aux anciens caches Full Impact.

## Physique et unités

L’unité des ordonnées d’étalonnage n’est pas démontrable à partir des fichiers. L’ancien site les appelait « kg », mais ce libellé ne prouve pas un étalonnage en kgf. Affichage prudent : « u. étal. ».

Modèle conservé, avec troncature d’origine :

```text
forceM = arrondi au dixième de la somme des trois forces interpolées
vitesseCoup = maximum intégré du MPU pendant le contact, seuil d’origine 1 m/s
limp = contact tronqué en ms
puissance = troncature(forceM × 9,81 × vitesseCoup)
energie = troncature(puissance × limp × 0,001)
```

Les labels W*/J* supposent que `forceM × 9,81` exprime des newtons. Cette hypothèse doit être confirmée par l’étalonnage. Il s’agit de l’estimation historique, pas d’une nouvelle intégrale physique validée. La vitesse mesure le mouvement estimé du capteur pendant le contact, pas nécessairement la vitesse du poing avant impact. Aucune correction physique arbitraire n’a été introduite.

## Format IMPACT_EVENT — version 1

Caractéristique `ef5b1001-9e8b-4af3-8df6-583d8fd43721`, service PAO, READ + NOTIFY.

Résultat logique **32 octets**, sans padding, tous les champs multioctets little-endian. Les nombres flottants sont IEEE 754 binary32. READ retourne le dernier résultat complet figé pour la lecture ; numéro 0 signifie « aucun impact ».

| Offset | Champ | Type | Taille | Unité |
|---:|---|---|---:|---|
| 0 | Numéro ESP32 | uint32 | 4 | compteur à partir de 1 |
| 4 | Force | float32 | 4 | unité d’étalonnage |
| 8 | Vitesse | float32 | 4 | m/s |
| 12 | Puissance | float32 | 4 | W sous hypothèse ci-dessus |
| 16 | Énergie | float32 | 4 | J sous hypothèse ci-dessus |
| 20 | Contact | uint32 | 4 | µs, converties en ms par le site |
| 24 | Intervalle début-début | uint32 | 4 | µs, premier coup = 0 |
| 28 | Début du coup | uint32 | 4 | ms de l’horloge appareil, modulo 2³² |

Pour contact/intervalle, `0xFFFFFFFF` signifie hors plage (environ 71,6 minutes), affiché « — ». Pour les mesures flottantes, NaN signifie indisponible ; puissance/énergie deviennent également indisponibles lorsque leur entrée l’est.

### Transport des notifications

Un résultat de 32 octets est envoyé en **trois notifications de 20, 20 et 10 octets**, compatibles avec le MTU ATT minimal de 23. C’est un événement logique atomique, et non trois impacts. Chaque notification contient :

| Offset | Champ | Type / taille |
|---:|---|---|
| 0 | Index fragment | uint8, 0 / 1 / 2 |
| 1 | Nombre de fragments | uint8, toujours 3 |
| 2 | Numéro du résultat | uint32 LE, 4 octets |
| 6 | Tranche du résultat | 14 / 14 / 4 octets |

Le fragment i transporte le résultat à partir de l’offset i × 14. Seul un résultat complet dont l’identifiant est cohérent est accepté. Les notifications utilisent l’API GATT pour ne pas modifier la valeur figée de READ pendant une lecture longue. L’interface GATT est récupérée par le hook public `BLEDevice::setCustomGattsHandler`, sans accéder aux membres privés de la bibliothèque.

### IMPACT_SYNC

Caractéristique `ef5b1002-9e8b-4af3-8df6-583d8fd43721`, même service, READ + WRITE.

READ = **20 octets** : cinq uint32 LE, dans l’ordre : identifiant aléatoire du démarrage, dernier numéro finalisé, plus ancien numéro conservé (0 si vide), compteur d’anomalies d’acquisition, heure actuelle appareil en ms. WRITE = **8 octets** : identifiant du démarrage + dernier numéro reçu contigu. Le firmware retransmet tous les numéros suivants présents dans son journal, puis les nouveaux impacts. Les demandes d’un autre démarrage ou d’un numéro futur sont rejetées. L’accusé ne supprime pas le journal.

Le protocole est limité à 2³²−1 résultats par démarrage ; un redémarrage planifié avant cette limite est requis. Le compteur historique float32 conserve sa limitation de précision après 2²⁴ ; le protocole moderne utilise uint32.

## Vérifications effectuées

- Syntaxe JavaScript contrôlée ; tests de décodage, fragmentation, doublons, ordre, frontière temporelle, valeurs manquantes, statistiques, cadence, rattrapage de 1 000 impacts simulés.
- Tests de l’application avec DOM/GATT simulés : connexion, affichage, remise à zéro, récupération d’un trou, reconnexion, redémarrage et tampon dépassé.
- Compilation native C++ avec interfaces Arduino/BLE simulées et avertissements traités comme erreurs ; tests du résultat final, vitesse précédente volontairement erronée, cas sans échantillon, tampon circulaire et commandes de reprise. Un paquet produit par ce C++ est décodé par le véritable module JavaScript.
- Correspondance des UUID, absence de doublons, conservation exacte des tables/interpolations, dimensions PNG et références HTML/manifest/cache vérifiées.
- **Non validés ici : compilation/link ESP32 avec le vrai cœur, rendu dans un navigateur réel, exécution radio et capteurs.** L’installation du cœur Arduino a été bloquée par l’accès réseau du compilateur ; le téléchargement du navigateur de contrôle a également échoué. Les tests natifs avec interfaces simulées ne remplacent pas ces vérifications. Aucun binaire ESP32 n’est livré ni présenté comme testé sur matériel.
- Les tests JavaScript reproductibles sont inclus dans `tests/` du ZIP (`node tests/core.test.mjs` et `node tests/app.test.mjs`, Node 24 utilisé ici).

Référence de compatibilité API : [migration officielle Arduino-ESP32 2.x vers 3.0](https://docs.espressif.com/projects/arduino-esp32/en/latest/migration_guides/2.x_to_3.0.html). Les API timers ayant changé, cette livraison vise explicitement le cœur 2.0.17 de la génération du code fourni.

## Procédure de test matériel recommandée

1. Confirmer la carte et les broches, installer Arduino-ESP32 2.0.17, compiler et téléverser le `.cpp` dans un sketch vide. Garder le PAO immobile pendant la calibration ; vérifier le message « Full Impact ready » à 115200 bauds.
2. Ouvrir le site HTTPS dans un navigateur compatible Web Bluetooth, Scanner puis Connecter. Vérifier les anciennes caractéristiques READ avec un client BLE et les nouvelles `EVENT`/`SYNC`.
3. Effectuer dix coups comptés, puis des séries rapprochées. Comparer le compteur de séance au nombre réel et au compteur ESP32. Vérifier absence de double comptage, évolution force/vitesse/puissance et durée du contact. Monter progressivement la cadence pour mesurer la limite matérielle réelle.
4. Démarrer une nouvelle séance sans redémarrer l’ESP32 : compteur local à zéro, numéros ESP32 poursuivis, seuls les nouveaux coups inclus. Faire aussi ce test pendant un contact et une rafale.
5. Déconnecter, faire quelques coups puis reconnecter : récupérer ces coups une seule fois. Tester une notification manquante, puis plus de 512 coups hors connexion : un dépassement doit être visible, sans statistiques prétendument complètes.
6. Redémarrer l’ESP32 après quelques coups : conserver l’historique local, afficher l’avertissement et accepter les nouveaux numéros. Débrancher le MPU sur banc pour vérifier qu’une mesure invalide ne réutilise jamais l’ancienne vitesse.
7. Vérifier écran étroit/large, passage Accueil/Mesures, trois métriques graphiques, puis rechargement hors ligne après une première ouverture en ligne. Le hors-ligne du site ne rend pas Web Bluetooth disponible dans un navigateur incompatible.
8. Confirmer les unités d’étalonnage et comparer les mesures à un moyen de référence avant d’interpréter W/J comme grandeurs physiques validées.

## Tableau de compatibilité

Service PAO : `ab78170e-b521-4b20-a9b4-5ddda15d7def` ; service LED : `5cf82c04-22ea-460f-b8fc-b2948f395556`.

| Donnée | Variable ESP32 | UUID | Type | Unité | Utilisation site |
|---|---|---|---|---|---|
| Force | forceM | afcddd98-855c-46c4-999e-db6d94000e5e | float32 LE, READ | étalonnage | affichage ancien firmware ; sinon EVENT |
| Intervalle | duree | 0bad9a60-4dac-4d2a-a7ad-e7084646ae0c | float32 LE, READ | s, centième tronqué | affichage ancien firmware ; sinon EVENT |
| Contact | limp | 1b58f50a-0bc8-4662-8f54-a21390d9910d | float32 LE, READ | ms entières | affichage ancien firmware ; sinon EVENT |
| Compteur appareil | impactM | 7c6bb376-7dc6-410d-a88f-f82681e6f02b | float32 LE, READ | coups depuis démarrage | affichage ancien firmware ; compteur local distinct |
| Vitesse | vitesseCoup | 796e497d-f961-46a1-bd9b-f72401def072 | float32 LE, READ | m/s | ancien firmware si présent ; sinon EVENT |
| Puissance | puissance | 36ded575-543b-46ef-b92c-47cae5c2627c | float32 LE, READ | W* | ancien firmware si présent ; sinon EVENT |
| Énergie | energie | 173912dd-1e03-48d6-aa14-88cfeaab1b09 | float32 LE, READ | J* | ancien firmware si présent ; sinon EVENT |
| Impact complet | history, Impact | ef5b1001-9e8b-4af3-8df6-583d8fd43721 | 32 octets logiques, READ + NOTIFY fragmenté | voir format | source exclusive de l’historique moderne |
| Synchronisation | bootId, latestId, faults, sendNext | ef5b1002-9e8b-4af3-8df6-583d8fd43721 | READ 20 octets / WRITE 8 octets | compteurs, ms | frontière de séance, reprise et diagnostics |
| LED, service LED | LED_PIN | bfb8b0b5-2651-40fe-86d1-060ce3c14449 | READ/WRITE ; commande premier octet | 0 éteint, non-zéro allumé | compatibilité conservée, non utilisée par le site |
