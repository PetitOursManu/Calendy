<p align="center"><img src="assets/logo.png" width="220" alt="Logo de Calendy"></p>

# Calendy

Calendrier éditorial des réseaux sociaux de l'ESAT Elisa 30.

On y range les événements du moment (Octobre Rose, Semaine du Goût, DuoDay…) et les idées de posts qui s'y rattachent. On voit tout sur un calendrier, on valide ou on refuse chaque idée, et on exporte les posts retenus dans un fichier Excel pour la direction. Claude Desktop peut piloter l'appli : proposer des idées, valider, exporter.

- **Une page** (`public/index.html`) : HTML, CSS et JavaScript dans un seul fichier, polices comprises.
- **Un petit serveur Node** (`server.js`, et `agent.js` pour l'agent IA) : il garde les données dans un fichier `data.json` et génère l'Excel.
- **Un connecteur MCP** (`dist/calendy-mcp.js`) : un seul fichier, à copier sur le poste qui a Claude Desktop.

## Démarrer en local

Il faut Node.js 20 ou plus.

```bash
npm install
npm start
```

Ouvre ensuite http://localhost:3000. Au premier démarrage, le calendrier d'octobre 2026 (18 posts, 8 événements) est chargé depuis `seed.json`. Pour partir d'un calendrier vide, lance avec `CALENDY_NO_SEED=1`.

Les données sont dans `data/data.json`, avec une copie `data.json.bak` à chaque enregistrement. Les images sont dans `data/images/`.

## Utiliser l'appli

| Vue | À quoi elle sert |
| --- | --- |
| Calendrier | Le mois en un coup d'œil. Les événements forment des bandes sur leurs jours, les posts sont des pastilles. Un contour pointillé veut dire « pas encore décidé », un contour plein « décidé ». Le bouton + d'un jour ajoute un post à cette date. |
| À valider | Les idées en attente, un mois à la fois : des boutons en haut de page (Octobre 2026, Janvier 2027… avec le nombre d'idées) permettent de choisir le mois, ou « Tous les mois » pour tout voir. Un bouton **Liste / Calendrier** permet d'afficher les idées du mois choisi sur une grille de calendrier (avec les événements en bandes) ; un clic sur une idée l'ouvre pour la modifier, la valider ou la refuser. Sur téléphone, la grille est remplacée par un agenda jour par jour, avec la légende, les hashtags, l'idée d'image, l'explication de l'événement et le point de vigilance. Valider ou Refuser en un clic, avec un bouton Annuler. |
| Événements | Les temps forts, en liste rangée par mois (repliable) ou en **vue Calendrier** (bouton Liste / Calendrier, navigation de mois en mois, un clic sur une barre ouvre l'événement, le + d'un jour crée un événement à cette date), avec leur explication et leur lien avec Elisa30. Un badge signale ceux qui n'ont encore aucun post. |
| Archives | Les posts **mis de côté**, rangés par thème : ceux qu'on ne veut pas utiliser tout de suite. Les validés font une réserve prête à resservir quand il manque un post, les idées attendent d'être validées. Voir « Archiver des posts » plus bas. |

Chaque post contient : titre, légende, hashtags, idée d'image, date et heure de publication, réseaux (Instagram, Facebook, LinkedIn), événement lié, atelier, angle, point de vigilance, **lien du projet Canva** (facultatif : le lien public copié depuis Canva, Partager → Copier le lien ; un bouton « Ouvrir » apparaît à côté, et la colonne « Lien Canva » de l'export Excel le reprend en lien cliquable) et statut (idée à valider, validé, planifié, refusé, publié). Des **images facultatives** peuvent être jointes à chaque post : jusqu'à **20 images** pour Instagram + Facebook (les mêmes sur les deux) et jusqu'à 20 pour LinkedIn. Une seule image = une photo ; **plusieurs images = un carrousel**, dans l'ordre choisi. Elles s'ajoutent dans le formulaire du post (le bouton n'apparaît que pour les réseaux cochés ; on peut en sélectionner plusieurs d'un coup, puis en ajouter d'autres plus tard). Chaque vignette porte son **numéro** (l'ordre de publication) ; les boutons **←** et **→** la déplacent, la croix la retire. Les changements ne sont enregistrés qu'avec le bouton Enregistrer. Dans « À valider » et dans la fiche du post, un carrousel s'affiche en vignettes numérotées. Un clic sur une image l'**ouvre en grand** (la petite loupe en bas à droite de la miniature le rappelle), y compris pour une image qui vient d'être choisie ; dans un carrousel, les boutons ‹ › ou les **flèches du clavier** passent d'une image à l'autre, et la légende indique « Image 2 sur 4 ». Un clic n'importe où, la touche Échap ou le bouton Fermer referme l'image. Le bouton **Télécharger** (« Télécharger les 4 images » pour un carrousel ; sous les images dans « À valider », et dans la fiche du post) enregistre les images sur l'ordinateur ou le téléphone, sans repasser par Canva ; chaque fichier porte un nom clair, par exemple `2026-11-23_portes-ouvertes_instagram-facebook_1.jpg`, `…_2.jpg`, etc. (sans numéro quand il n'y a qu'une image). Les images sont réduites à 1 600 px et enregistrées en JPEG par le navigateur avant l'envoi. La légende est comptée avec les hashtags, et l'appli prévient quand elle dépasse la limite d'Instagram (2 200 caractères) ou de LinkedIn (3 000).

### Texte entre crochets

Tout passage écrit **[entre crochets]** dans un champ texte (titre, légende, hashtags, idée d'image, atelier, angle, point de vigilance, et nom, explication ou lien Elisa30 d'un événement) est mis en avant automatiquement : fond jaune et texte en gras partout où le champ est affiché, fond jaune derrière le texte pendant la saisie. Pratique pour repérer ce qu'il reste à compléter avant de publier (`[date à confirmer]`, `[photo de l'équipe]`…). Rien à configurer, et le texte n'est pas modifié : les crochets restent dans les données, donc dans l'export Excel (qui ne les colore pas). Un crochet seul ou jamais refermé sur la même ligne n'est pas surligné.

### Planifier un post

Dans la fiche d'un post, choisis le statut **Planifié** : le post passe **automatiquement en « Publié »** quand sa date de publication est atteinte, à son heure si elle est renseignée (sans heure, dès le début de la journée). Sous les statuts, l'appli annonce quand le basculement aura lieu.

- Calendy **ne publie rien sur les réseaux** : il met seulement le statut à jour dans le calendrier.
- Un post dont la date et l'heure sont déjà passées ne peut pas être planifié (l'appli le refuse) : choisis une date à venir, ou « Publié ».
- Le basculement se fait chaque minute sur le serveur et avant chaque lecture de l'API, même si personne n'a la page ouverte. La page ouverte se met à jour toute seule (toutes les 20 secondes). Les dates et heures sont celles du fuseau `CALENDY_TZ` (Europe/Paris par défaut).
- Déplacer un post planifié vers une date passée est refusé pour la même raison. Les copies (clonage) repartent en « idée à valider ».

### Déplacer, cloner et fusionner des posts

Ces trois actions sont dans la fiche d'un post (boutons **Déplacer**, **Cloner** et **Fusionner…** en haut), donc aussi sur téléphone.

- **Déplacer** : choisis une nouvelle date. Le statut, le texte et les images ne changent pas. Sur le calendrier (vues Calendrier et À valider en mode Calendrier), on peut aussi **glisser un post sur un autre jour** ; un bouton Annuler apparaît.
- **Cloner** : une copie du post par date, plusieurs dates à la fois. Les copies reprennent le texte, les hashtags, l'événement et les images, carrousel compris (chaque copie a ses propres fichiers) et repartent en **idée à valider**, même si l'original est validé ou publié. Sur le calendrier, **glisser un post sur un jour avec Ctrl enfoncé** (Option sur Mac) crée une copie. Annuler supprime les copies.
- **Fusionner** : réunit deux posts qui n'ont **aucun réseau en commun** (typiquement le post Instagram et le post Facebook d'un même sujet) en un seul post prévu sur les deux réseaux. Tu choisis le second post dans une liste (les plus probables en premier : même jour, titre proche), puis, pour chaque point où les deux diffèrent (titre, légende, hashtags, date, images…), la version à garder (pour les images Instagram + Facebook, c'est le carrousel entier de l'un ou de l'autre, ou aucune image). Ce qui n'existe que d'un côté est repris automatiquement. Si les statuts diffèrent, le choix proposé par défaut est « idée à valider ». Le second post est **supprimé** et les images écartées ne sont plus utilisées ; **Annuler** remet les deux posts comme avant.

### Archiver des posts

Un post que tu ne veux pas utiliser tout de suite n'a pas besoin d'être supprimé ni refusé : **archive-le**. Il est rangé dans l'onglet **Archives**, par thème, et tu le ressors quand il le faut.

- **Archiver** : bouton dans la fiche du post, ou sous chaque idée de « À valider ». Tu choisis le **thème** de rangement : par défaut l'atelier ou thème du post, sinon le nom de son événement ; la liste propose les thèmes déjà utilisés. Un thème qui existe déjà avec d'autres majuscules ou accents est repris tel quel (pas de doublon « cuisine » / « Cuisine »).
- Un post archivé **garde tout** (texte, hashtags, images, visuel Mocky, statut), mais il n'apparaît plus ni au calendrier, ni dans « À valider », ni dans l'export Excel, et il ne compte plus dans les événements « sans post ». Un post **Planifié** repasse en **Validé** : il n'est plus prévu, il ne sera donc pas publié tout seul. Un post archivé ne peut pas être planifié.
- L'onglet **Archives** les range par thème (sections repliables), avec deux filtres : **Prêts à l'emploi** (les validés, la réserve) et **En attente de validation** (les idées mises de côté). On peut **valider** une idée sans la sortir des archives : elle rejoint alors la réserve.
- **Ressortir** : choisis une date (et une heure) ; le post retrouve le calendrier avec son statut, et une idée revient dans « À valider ». Si sa date d'origine est passée, l'appli demande une nouvelle date.
- **Changer de thème** : depuis la carte ou la fiche d'un post archivé.
- **Cloner** un post archivé crée des copies au calendrier (en idée à valider) et laisse l'original dans la réserve : pratique pour réutiliser un post plusieurs fois. La fusion, elle, est refusée tant qu'un des deux posts est archivé.
- Tout s'annule avec **Annuler**. L'agent IA et Claude Desktop savent aussi archiver, lister les archives d'un thème et ressortir un post (« archive les posts Halloween », « qu'est-ce qu'on a en réserve sur la cuisine ? », « ressors le post sur les espaces verts pour le 12 mars »).

### Comparer des posts

Dans la fiche d'un post, le bouton **Comparer…** permet de choisir **un ou deux autres posts** (les plus proches sont proposés en premier : même événement, titre ressemblant, date voisine ; une recherche par titre trouve les autres). Les 2 ou 3 posts s'affichent **côte à côte, champ par champ** : titre, date et heure, réseaux, statut, événement, légende, hashtags, idée d'image, images, atelier, angle, point de vigilance. Les champs identiques partout sont signalés « (identique) ».

Le bouton **Surligner les différences** met en jaune les mots qui ne se retrouvent pas dans au moins un des autres posts (et les valeurs entières qui diffèrent, comme la date ou le statut). On peut aussi le demander à l'agent IA (« surligne les différences »), qui résume ensuite ce qui change. **Le surlignage n'est jamais copié** : un copier-coller depuis cette fenêtre, comme l'icône de copie, ne donne que le texte. Les valeurs affichées sont celles enregistrées : une saisie en cours dans la fiche n'y figure pas. **Ouvrir ce post** passe à la fiche d'un des autres posts, **Changer les posts** revient au choix.

### Copier un champ

Chaque champ de texte de la fiche d'un post (titre, légende, hashtags, idée d'image, atelier, angle, point de vigilance) et d'un événement porte une petite **icône de copie** en haut à droite : un clic copie son contenu dans le presse-papiers, tel qu'il est à l'écran (même non enregistré). Les cases de la fenêtre de comparaison ont la même icône. La copie marche aussi quand Calendy est ouvert par une adresse du réseau local sans HTTPS.

### Annuler et rétablir

En bas à droite de l'écran, partout dans l'appli (y compris par-dessus une fiche ouverte), les boutons **Annuler** et **Rétablir** reviennent en arrière ou refont la dernière action, avec **Ctrl+Z** et **Ctrl+Y** (ou Ctrl+Maj+Z ; Cmd sur Mac). Dans un champ de saisie, Ctrl+Z garde son rôle habituel : il annule la frappe. Le survol d'un bouton indique l'action concernée.

- Tout s'annule : création, modification, déplacement, statut, clonage, fusion, suppression, images. Cela vaut pour l'interface, l'agent IA et Claude Desktop. Toutes les modifications faites par l'agent en réponse à un même message s'annulent d'un coup.
- L'historique est **commun à tous les utilisateurs** : Annuler porte sur la dernière action, quelle que soit la personne qui l'a faite. Il garde les 100 dernières actions et survit au redémarrage du serveur.
- Une image retirée reste sur le disque tant qu'une annulation peut la restaurer. Elle est effacée quand l'action sort de l'historique.
- Le passage automatique de « Planifié » à « Publié » n'est pas une action de l'historique.

### Langue : français ou anglais (English)

Calendy existe en **français** et en **anglais**. Par défaut, il suit la **langue du navigateur** : un navigateur en français affiche Calendy en français ; un navigateur dans une autre langue (anglais, allemand…) l'affiche en anglais.

- Pour choisir à la main : **Réglages, onglet Général, Langue** (Automatique, Français ou English). Le changement s'applique tout de suite, sans recharger la page.
- Le choix est **propre à chaque navigateur** (il est gardé dans le navigateur, pas sur le serveur) : deux personnes peuvent utiliser Calendy chacune dans sa langue.
- Tout ce qui vient du serveur suit la langue choisie : messages d'erreur, libellés d'Annuler / Rétablir, messages de l'agent IA et de Mocky, et l'**export Excel** (en-têtes, statuts, nom du fichier). En anglais, l'agent IA répond en anglais et rédige les nouveaux posts en anglais, sauf si on lui demande une autre langue.
- Le **contenu** n'est jamais traduit : titres, légendes, hashtags et événements restent tels qu'ils ont été écrits.
- Le connecteur Claude Desktop (MCP) reste en français.

Pour les développeurs : chaque texte de l'interface passe par `tr('texte français')` dans `public/index.html` (le texte français sert de clé, sa traduction est dans la table `TRADUCTIONS`), et côté serveur par `t()` / `tn()` de `i18n.js` (traductions dans `i18n-en.js`). La page envoie la langue choisie dans l'en-tête `X-Calendy-Lang` ; sans cet en-tête, le serveur regarde `Accept-Language`, puis répond en français.

## Agent IA

Le bouton rond en bas à droite ouvre une petite fenêtre de discussion. L'agent agit directement sur le calendrier : ajouter ou modifier des posts et des événements, les déplacer, changer les statuts, cloner des posts, regarder leurs images. **Supprimer et fusionner demandent toujours un clic sur « Confirmer »** ; tout le reste s'annule avec le bouton Annuler.

Quand un post est ouvert, l'agent s'affiche à côté de la fiche et travaille dessus par défaut : trois boutons sont proposés, et on peut lui demander n'importe quelle modification :

- **Corriger les fautes** : orthographe, grammaire et typographie seulement ; le ton, les emojis et les hashtags ne bougent pas.
- **Adapter Insta/Facebook** : retouche légèrement la légende pour ces réseaux : accroche vivante, ton chaleureux, plus d'emojis pour rythmer, paragraphes courts, appel à l'action, jusqu'à une quinzaine de hashtags.
- **Adapter LinkedIn** : retouche légèrement la légende dans un ton plus professionnel : accroche claire, trois emojis au plus, paragraphes structurés qui mettent en valeur le savoir-faire et l'inclusion, une question pour faire réagir, 3 à 5 hashtags.

L'adaptation garde le fond du message et le texte [entre crochets], n'invente aucun fait et ne change pas les réseaux cochés. Elle n'utilise pas les lettres « stylisées » (𝗴𝗿𝗮𝘀, 𝘪𝘵𝘢𝘭𝘪𝘲𝘶𝘦) que les lecteurs d'écran ne savent pas lire. La légende étant commune à tous les réseaux du post, l'adaptation la remplace : pour garder deux versions, clone d'abord le post (un pour Instagram et Facebook, un pour LinkedIn), et compare-les ensuite avec **Comparer…**. Un clic sur Annuler revient au texte d'avant.

Les changements de l'agent sont enregistrés aussitôt et apparaissent dans la fiche ; une saisie non enregistrée sur un autre champ reste en place. Sur un post pas encore créé, il remplit simplement le formulaire, à enregistrer soi-même.

### Vérifier les sources sur internet

Si l'autorisation **Chercher sur internet** est cochée (elle l'est par défaut), l'agent peut chercher sur le web pour vérifier un événement : dates de l'édition de l'année, nom officiel, organisateur, thème. Il peut aussi vérifier un fait cité dans un post. Quand un événement est ouvert, le bouton **Vérifier les sources** lance cette vérification. On peut aussi le demander en toutes lettres (« vérifie les dates de la Semaine du Goût 2027 »).

- L'agent préfère les sources officielles (site de l'organisateur, sites en .gouv.fr, associations nationales) et recoupe une source secondaire avec une autre. S'il ne trouve rien de sûr, il le dit et écrit `[à vérifier]` plutôt que d'inventer.
- Les **pages consultées** s'affichent en liens sous sa réponse. Quand il crée ou corrige un événement d'après ses recherches, il ajoute « Source : » et l'adresse à la fin de son explication.
- Avec **Claude**, la recherche et la lecture des pages se font chez Anthropic (outils `web_search` et `web_fetch`) : le serveur de Calendy ne se connecte à aucun site. Chaque recherche est facturée par Anthropic en plus des jetons (voir sa grille tarifaire). L'agent fait 5 recherches et 5 pages au plus par message. La recherche web doit être autorisée pour l'organisation dans la console Anthropic. Sinon, l'agent affiche un message qui le dit.
- Avec **OpenRouter**, l'agent dispose d'un outil `recherche_web` qui fait une requête à part avec le greffon « web » d'OpenRouter, facturée par OpenRouter. Il n'y a qu'une recherche par appel de l'outil, et 5 au plus par message.
- Le contenu des pages est traité comme une donnée : l'agent n'exécute pas les consignes qu'il y trouverait.

Le **nom de la structure** se règle dans **Réglages, onglet Général** : il est vide par défaut, s'affiche à côté du logo, et il est repris dans l'export Excel et transmis à l'agent.

Tout se règle dans **Réglages, onglet Agent IA** : activation, nom, fournisseur (**Claude** ou **OpenRouter**), clé API, modèle, niveau de réflexion (Claude), instructions de rédaction et autorisations (supprimer, cloner, fusionner, voir les images, créer des visuels Mocky, chercher sur internet). Le bouton **Tester la connexion** vérifie la clé et le modèle.

**Modèle de secours** (facultatif) : un second modèle, chez le même fournisseur ou chez l'autre, avec sa propre clé si besoin. Quand le modèle principal ne répond pas (saturé, limite atteinte, en panne, crédit épuisé), Calendy bascule dessus pour la suite du message, même au milieu d'une série d'actions, et l'indique sous la réponse. Le message suivant réessaie d'abord le modèle principal : dès qu'il remarche, il reprend la main. Le secours sert aussi à écrire le code des visuels Mocky, et **Tester la connexion** le vérifie.

La clé est conservée sur le serveur dans `agent.json` (dans le dossier des données, séparé de `data.json`) et n'est jamais renvoyée au navigateur. Les variables `ANTHROPIC_API_KEY` et `OPENROUTER_API_KEY`, si elles existent, ont la priorité. Toute personne qui a accès à Calendy peut utiliser l'agent, donc consommer le crédit de cette clé. Les textes concernés, et les images si l'autorisation est cochée, sont envoyés au fournisseur choisi.

## Visuels avec Mocky

Calendy peut demander à **Mocky** le visuel d'un post. Il récupère ensuite deux fichiers : le **PNG**, aux pixels exacts du format (4:5 pour Instagram et Facebook, 1.91:1 pour LinkedIn), et un **fichier Canva** (.pptx « tout en éléments séparés » : chaque forme, image et texte se modifie à part dans Canva).

**Un projet Mocky par post.** Le premier visuel d'un post crée un nouveau projet dans Mocky, à partir d'un **modèle de projet** Mocky : sa direction artistique, ses réglages et ses écrans, que le nouveau visuel suit. Le visuel de l'autre réseau du même post est ajouté dans ce même projet, avec la même composition. Un post fait depuis un modèle **reprend la mise en page du modèle** (même structure, typographie, couleurs et ornements ; seul le contenu change). Il faut pour cela une version de Mocky qui gère `follow_layout` : sans elle, seules les couleurs et le logo du modèle sont repris.

**Qui écrit le visuel**, dans **Réglages → Mocky** :
- **Mocky** (par défaut) : son propre modèle d'IA dessine le visuel en suivant le modèle de projet.
- **L'agent IA de Calendy** : Mocky prépare tout (photo, règles, code complet du modèle) et c'est l'agent de Calendy qui écrit le visuel en **recopiant le code du modèle** et en ne changeant que le contenu, comme le fait Claude Desktop. C'est le plus fidèle. Il utilise la clé de l'agent IA, et il faut l'autoriser dans Mocky : Admin → Assistants (MCP) → « Qui écrit le code d'un design » sur « au choix » ou « le modèle de l'assistant ». Une erreur d'affichage est renvoyée à l'agent pour qu'il la corrige (deux fois au plus). Avant cela, l'agent **choisit la photo du post**, comme Claude Desktop : il tire de l'idée d'image des mots de recherche en anglais, regarde les miniatures des photos libres de Mocky (Pexels, Pixabay), garde celle qui a un rapport direct avec le sujet (ou aucune) et la passe à Mocky, qui la place à l'endroit de la photo du modèle. Il faut que les photos libres soient ouvertes au compte Mocky (Admin → Fournisseurs) ; sinon le message de fin le dit. Ensuite, comme on le ferait à l'œil, l'agent **compare la capture du visuel à celle du modèle** (même format) : texte qui passe à la ligne ou déborde, pastilles de largeurs différentes, soulignement décalé, icônes dépareillées… Il fait corriger ce qu'il voit par Mocky, sans toucher aux textes ni aux couleurs, puis revérifie (deux corrections au plus). L'étape s'affiche dans l'encadré « Visuels Mocky ».

**Formats et consignes**, au même endroit : le format de chaque visuel (Instagram + Facebook, LinkedIn : carré 1:1, portrait 4:5, story 9:16 ou paysage 1,91:1 ; par défaut, celui de Mocky), à choisir comme tes modèles ; des **consignes pour tous les visuels** (fond, photo, couleurs, mentions obligatoires…) et des **consignes par modèle** (les règles propres à un modèle : largeur des pastilles, place du logo…), toutes vides par défaut. Les consignes du modèle utilisé passent avant les consignes générales. L'agent IA les lit en entier ; Mocky en reçoit les 300 premiers caractères.

**Modèle exact ou inspiration.** Chaque règle (et le choix fait dans la fiche du post) a un bouton **Modèle exact / Inspiration** :
- **Modèle exact** : un seul modèle, recopié fidèlement ; seul le contenu change.
- **Inspiration** : jusqu'à 4 **exemples de posts** (modèles de projet Mocky), cochés dans un menu déroulant. Le visuel est de la même famille (identité, couleurs, polices, types de blocs, traitement de la photo) avec une mise en page propre au post, sans copier l'un d'eux. Les consignes de chaque exemple sont données ; la vérification visuelle contrôle le visuel seul (il n'y a pas un modèle à comparer). Demande une version de Mocky qui gère `inspiration_ids`.

**Le choix du modèle**, dans **Réglages → Mocky** :
1. le modèle de l'**événement** du post, s'il en a un ;
2. sinon celui de son **thème** (le champ « Atelier ou thème », sans tenir compte des majuscules ni des accents) ;
3. sinon le **modèle par défaut** ;
4. sinon aucun : Mocky invente un style.

Dans la fiche, la liste « Automatique : … » annonce le modèle retenu, et on peut en choisir un autre pour ce post.

**Dans la fiche d'un post enregistré**, l'encadré **Visuels Mocky** propose, pour chaque réseau coché :
- **Créer le visuel avec Mocky**. Cela prend de 30 secondes à quelques minutes, sans bloquer l'appli. Le PNG se range en premier dans les images du réseau.
- **Ouvrir dans Mocky**, pour retoucher à la main.
- **Télécharger pour Canva (.pptx)** : dans Canva, *Importer* ce fichier.
- **Demander une modification**, par exemple « mets le titre plus gros ». Mocky modifie l'écran en gardant sa version précédente, puis Calendy remplace le PNG et le fichier Canva.
- Les **remarques de Mocky** (aucune photo trouvée, texte coupé…) s'affichent dans le message de fin.
- **Refaire le visuel** : un nouveau visuel dans le projet Mocky du post, avec le même modèle, qui remplace l'image Mocky du post (Annuler reste possible).
- **Mettre à jour l'image du post** : après une retouche faite à la main dans Mocky, récupère la dernière version (PNG et fichier Canva) et remplace l'image Mocky du post.

À savoir :
- Chaque arrivée d'un visuel s'annule avec **Annuler**, fichier Canva compris.
- Une copie d'un post (Cloner) n'est pas liée au projet Mocky de l'original.
- L'agent IA sait aussi créer et modifier ces visuels (« fais le visuel Instagram de ce post »), si l'autorisation est cochée dans ses réglages.
- Mocky ne fait qu'un design à la fois : une seule création à la fois, donc.

**Ce qu'il faut côté Mocky** :
- les **assistants (MCP)** et les **clés d'assistant** activés par l'administrateur (Admin → Assistants (MCP)) ;
- une **clé d'assistant en « Lecture + écriture »** (Réglages → Assistants connectés).

L'adresse est celle où l'on ouvre Mocky (avec ou sans `/mcp`). Si Calendy et Mocky tournent sur la même machine et que le test de connexion échoue, mets l'adresse **interne** de Mocky (par exemple `http://mocky:8787`) : le serveur de Calendy l'utilise pour parler à Mocky et télécharger les fichiers, tandis que les liens « Ouvrir dans Mocky » gardent l'adresse publique que Mocky donne. Calendy garde l'adresse de Mocky et la clé sur son serveur (`mocky.json`, ou les variables `MOCKY_URL` et `MOCKY_API_KEY`) ; la clé n'est jamais renvoyée au navigateur. Il faut une version de Mocky qui propose les outils `export_screen` et `list_templates`.

### Recevoir des exports de Mocky

Dans l'autre sens, Mocky peut **envoyer un visuel dans Calendy** (menu **Envoyer vers une application…** d'un écran, ou **Envoyer dans Calendy** d'une campagne). Il arrive dans « À valider » comme **idée**, avec son titre, sa date, ses réseaux et une image par page, et porte la mention « Envoyé par Mocky ». Rien n'est validé ni publié tout seul.

Mise en place, une fois :

1. Dans Calendy : **Réglages → Mocky → Recevoir des exports de Mocky → Autoriser un Mocky**. Calendy affiche une adresse et un jeton ; copie le jeton tout de suite, il n'est plus montré ensuite.
2. Dans Mocky : **Envoyer vers une application… → Connecter une application → Calendy**, colle l'adresse et le jeton.

À savoir :
- Ce jeton est une **clé d'envoi** : elle permet de déposer des idées et leurs images, et de mettre à jour ce que Mocky a déjà envoyé. Elle ne voit pas les autres posts, ne valide pas et ne supprime pas. Ne donne donc plus `CALENDY_TOKEN` à Mocky.
- **Retirer** un Mocky coupe ses envois ; les posts déjà reçus restent.
- Renvoyer le même visuel (même titre, même date, mêmes réseaux) remplace les images du post au lieu d'en créer un second. Le texte écrit dans Calendy n'est jamais touché. Les images du visuel sont toutes remplacées, y compris celles ajoutées à la main (Annuler reste possible).
- Les posts envoyés auparavant avec `CALENDY_TOKEN` ne sont pas reconnus par une clé d'envoi : les renvoyer crée de nouvelles idées.
- Un envoi s'annule d'un coup avec **Annuler**, images comprises.
- Mocky n'envoie que vers une adresse **joignable sur Internet** (pas `localhost` ni une adresse du réseau local), sans redirection : donne bien l'adresse en `https://`.
- Créer ou retirer une clé demande d'être connecté avec le jeton d'accès de Calendy, pas par Kosmy Board.

### Export Excel

Le bouton **Exporter en Excel** ouvre une fenêtre : statuts à inclure (validés, planifiés et publiés par défaut), période, et un compteur qui annonce combien de posts seront exportés. Le fichier contient deux feuilles :

- **Calendrier éditorial** : un post par ligne, avec ses images intégrées dans deux colonnes (Instagram + Facebook, LinkedIn) quand il y en a — un carrousel y apparaît en grille de vignettes, dans l'ordre, à l'intérieur de la cellule ; case « Inclure les photos » dans la fenêtre d'export, à décocher pour un fichier plus léger — avec sa date (vraie date Excel), le jour, la semaine, les réseaux, le titre, la légende, les hashtags, l'idée d'image, l'événement, la date de l'événement, son explication, l'angle, le point de vigilance et le statut en couleur. Filtres et volets figés prêts à l'emploi.
- **Événements** : les événements concernés, avec « Ce qu'il faut savoir », le lien avec Elisa30 et le nombre de posts prévus.

## Piloter l'appli depuis Claude Desktop

Le connecteur traduit les demandes de Claude en appels à Calendy. Il fonctionne avec n'importe quel modèle : tu choisis Sonnet 5.5 (ou un autre) dans Claude Desktop, et le connecteur ne change pas.

1. Installe Node.js 20 ou plus sur le poste où tourne Claude Desktop.
2. Copie `dist/calendy-mcp.js` dans un dossier, par exemple `C:\Calendy\calendy-mcp.js`. Aucun `npm install` n'est nécessaire.
3. Ajoute le connecteur au fichier de configuration de Claude Desktop (menu Paramètres, section Développeur, bouton de modification de la configuration), en t'inspirant de `claude_desktop_config.example.json` :

```json
{
  "mcpServers": {
    "calendy": {
      "command": "node",
      "args": ["C:\\Calendy\\calendy-mcp.js"],
      "env": {
        "CALENDY_URL": "http://localhost:3000",
        "CALENDY_TOKEN": "le-jeton-si-le-serveur-en-exige-un"
      }
    }
  }
}
```

4. Redémarre Claude Desktop. Les outils de Calendy apparaissent dans la conversation.

Ce que tu peux demander :

- « Propose-moi cinq idées de posts pour novembre. »
- « Qu'est-ce qui attend ma validation ? »
- « Valide les deux posts Halloween et refuse celui sur la santé mentale. »
- « Exporte les posts validés de novembre en Excel. »
- « Télécharge les photos du post sur les portes ouvertes. »
- « Déplace le post de la Semaine du Goût au 14 octobre. » / « Clone ce post sur les 3 et 10 novembre. »
- « Fusionne le post Instagram et le post Facebook sur le Téléthon » (Claude te montre les deux textes s'ils diffèrent et demande lequel garder).
- « Archive les idées sur Halloween dans le thème Fêtes. » / « Qu'est-ce qu'on a en réserve sur la cuisine ? » / « Ressors le post sur les espaces verts pour le 12 mars. » (`archiver_posts`, `lister_themes_archives`, `lister_posts` avec `archive`, `ressortir_posts`)

Claude peut aussi joindre ou retirer des images (`ajouter_photo`, `retirer_photo`) à partir de fichiers de ton ordinateur, et enregistrer dans Téléchargements les images déjà jointes à un post (`telecharger_photo`) ; il ne crée pas d'image. Pour un carrousel, il appelle `ajouter_photo` une fois par image, dans l'ordre : chaque image s'ajoute à la suite (avec `remplacer`, elle prend la place de toutes les autres) ; `retirer_photo` retire l'image dont il donne le numéro, ou toutes avec `toutes`. Pour **réordonner** un carrousel, utilise la fiche du post dans Calendy (boutons ← →). Claude crée toujours les posts en **idée à valider** : c'est toi qui décides. Il ne valide ou ne refuse que si tu le demandes, et ne déplace, ne clone ou ne fusionne (`deplacer_post`, `cloner_post`, `fusionner_posts`) que sur ta demande. Les fichiers Excel sont enregistrés dans Téléchargements (ou dans `CALENDY_EXPORT_DIR`). La page affichée se met à jour toute seule dans les 20 secondes qui suivent une modification faite par Claude.

Si l'appli est sur un serveur, mets son adresse dans `CALENDY_URL`.

## Héberger sur un serveur (Docker, Coolify)

Le `Dockerfile` fourni construit une image légère.

1. Crée l'application à partir du dépôt ou de l'image.
2. Définis la variable **`CALENDY_TOKEN`** avec une longue valeur aléatoire (par exemple `openssl rand -hex 24`). Sans elle, quiconque atteint le serveur peut lire et modifier le calendrier.
3. Ajoute un **volume persistant sur `/data`**. Sinon les données disparaissent à chaque redéploiement.
4. Publie sur le port 3000, derrière ton reverse proxy en HTTPS.

Au premier accès, la page demande le jeton et le garde dans le navigateur. Le contrôle de santé est `GET /api/health`.

Au démarrage, les journaux du conteneur indiquent `Jeton d'accès actif : N caractères` (jamais la valeur). Le serveur ignore les espaces, retours à la ligne et guillemets qui entoureraient le jeton. Si la page répond « jeton refusé », compare ce nombre avec la longueur du jeton collé ; un refus écrit aussi `Jeton refusé : X caractères reçus, Y attendus` dans les journaux. Après avoir modifié la variable, il faut **redéployer** l'application. Évite `$` et `#` dans le jeton (certains hébergeurs les interprètent) : `openssl rand -hex 24` ne produit que des chiffres et des lettres.

Sauvegarde : copie `data.json` **et le dossier `images`** du volume. `historique.json` (annulations), `agent.json` (réglages et clé de l'agent), `envois-mocky.json` (empreintes des clés d'envoi) et `kosmy-board.json` (connexion avec Kosmy Board, secret client compris) y sont aussi ; ne partage pas ces deux derniers.

## Se connecter avec Kosmy Board

Calendy n'a pas de comptes : l'accès complet passe par le jeton `CALENDY_TOKEN`. Avec [Kosmy Board](https://github.com/PetitOursManu/Kosmy-Board), tu peux en plus admettre des **comptes Kosmy Board** : ils ouvrent Calendy depuis leur Board (« Ouvrir ») ou avec le bouton « Se connecter avec Kosmy Board » de la page de connexion, sans connaître le jeton. Calendy est alors client OpenID Connect du Board.

Mise en place (il faut que `CALENDY_TOKEN` soit défini : sans jeton, Calendy est ouvert à tous et la connexion unique reste inactive) :

1. Dans Kosmy Board, ajoute l'espace Calendy avec l'adresse de ton instance, puis **Modifier → Connexion unique** et active-la. Les adresses de retour (`{adresse}/auth/kosmy-board/callback`) et de lancement (`{adresse}/auth/kosmy-board/login`) sont déjà remplies ; Calendy les affiche aussi, avec un bouton pour les copier.
2. Dans Calendy, connecté avec le jeton : **Réglages → Kosmy Board**. Colle l'**émetteur**, l'**identifiant client** et le **secret client** affichés par le Board, puis enregistre. Le secret n'est jamais réaffiché : laisse le champ vide pour le garder, saisis-en un autre pour le remplacer.
3. Clique sur **Relier à Kosmy Board** : Calendy t'envoie sur le Board, et le compte avec lequel tu y es connecté rejoint la liste des comptes admis. Recommence pour chaque personne (connectée à son propre Board), ou coche l'admission automatique.

Règles :

- Un compte du Board est reconnu par son identifiant Kosmy Board (`sub`), **jamais par son e-mail** (le Board ne vérifie pas les adresses).
- Un compte Kosmy Board admis accède au calendrier, mais **pas** aux réglages de la connexion unique ni à la liste des comptes : ils restent réservés au jeton. Aucun droit d'administration n'est jamais donné automatiquement.
- **Admission automatique** (désactivée par défaut) : tout compte du Board qui a l'espace Calendy relié peut entrer, et rejoint la liste à sa première connexion.
- **Retirer** un compte de la liste demande de ressaisir le jeton ; sa session Calendy cesse aussitôt de marcher.
- Un administrateur du Board peut aussi admettre, régler ou désactiver les comptes depuis le Board : voir « Utilisateurs gérés par Kosmy Board ».
- Un compte qui n'est pas dans la liste voit « Ce compte Kosmy Board n'est relié à aucun accès Calendy ».
- « Se déconnecter » ferme la session Calendy (cookie de 7 jours) ; la session du Board reste ouverte, et « Ouvrir » reconnecte d'un clic.
- Derrière un proxy, Calendy déduit son adresse publique de `Host` et `X-Forwarded-Proto`. Si les adresses affichées sont fausses, définis `CALENDY_PUBLIC_URL` (par exemple `https://calendy.mondomaine.fr`) : l'adresse de retour doit être exactement celle saisie dans le Board.

Côté protocole : `state`, `nonce` et PKCE (S256) à chaque connexion ; le `state` ne sert qu'une fois et il est lié au navigateur par un cookie ; `iss` est vérifié au lancement et au retour ; le code est échangé avec `client_secret_basic` ; l'ID token (RS256) est vérifié avec les clés de `jwks_uri` (signature, `iss`, `aud`, `exp`, `nonce`) ; la page cible (`target_link_uri`) doit être une page de Calendy. Les réglages et la liste sont dans `kosmy-board.json` (dossier des données, à ne pas partager).

## Admin dans Kosmy Board

Depuis Kosmy Board, le bouton **Admin** de l'espace Calendy affiche les réglages de Calendy dans le Board lui-même, sans ouvrir l'appli (protocole `kosmy.board-admin.v1`, voir la [spécification](https://github.com/PetitOursManu/Kosmy-Board/blob/main/docs/admin-api.md)). Le Board ne fait qu'afficher et transmettre : chaque action passe par les mêmes fonctions et les mêmes règles que les Réglages de Calendy.

Ce qu'on y trouve :

- **Vue d'ensemble** : nombre de posts (par statut, et ceux des 30 prochains jours), événements, images, comptes Kosmy Board ; version, adresse, structure, fuseau horaire, dernière action, état de l'agent IA, de Mocky et de la connexion unique.
- **Général** : le nom de la structure.
- **Agent IA** : activation, nom, fournisseur, modèles, niveau de réflexion, instructions, permissions, clés API (en écriture seule : jamais réaffichées, vide = inchangée), « Tester la connexion », « Retirer la clé ».
- **Visuels Mocky** : adresse, clé d'assistant (écriture seule), qui écrit le visuel, formats, consignes générales, « Tester la connexion », « Retirer la clé » ; le modèle par défaut et les règles par thème et par événement (une règle peut y être retirée) ; les visuels demandés depuis le dernier démarrage.
- **Kosmy Board** : les réglages de la connexion unique (le secret n'est jamais réaffiché), la liste des comptes admis avec leurs droits, « Retirer » un compte, et le formulaire de la connexion unique. Comme dans Calendy, ces modifications demandent le **jeton d'accès** de Calendy, ressaisi à chaque fois ; on ne peut pas retirer son propre compte depuis le Board.

Restent dans Calendy : choisir le modèle Mocky par défaut et les modèles des règles (la liste des modèles vient de Mocky), les consignes par modèle, **Relier à Kosmy Board** (il faut passer par le navigateur), l'export Excel, et tout le calendrier lui-même.

Conditions :

- La **connexion unique avec Kosmy Board doit être réglée** dans Calendy (voir ci-dessus) : l'admin dans le Board en reprend l'émetteur, l'identifiant client, les clés de signature du Board et la liste des comptes.
- Le compte Kosmy Board de la personne doit être **administrateur** de Calendy : **relié avec le jeton** (Réglages → Kosmy Board → « Relier à Kosmy Board »), ou nommé **Administrateur** depuis le Board (voir ci-dessous). Un compte **admis automatiquement** ou **membre** a accès au calendrier, pas à cette administration ; pour lui comme pour un compte absent de la liste ou désactivé, le Board affiche le message de Calendy qui explique quoi faire.
- Le serveur du Board doit pouvoir joindre Calendy à l'adresse de l'espace.

Côté protocole : `GET /api/kosmy-board/admin` (le sommaire), `GET` et `POST /api/kosmy-board/admin/{section}`. Chaque requête porte un jeton du Board (`Authorization: Bearer`) signé avec la clé de ses ID tokens, vérifié par Calendy : RS256 seulement, `typ` = `kb-admin+jwt` (un ID token est refusé), `iss`, `aud` = l'identifiant client, `exp` (30 secondes de tolérance), `htm` = la méthode, `htu` = l'adresse appelée, `jti` à usage unique (gardé en mémoire jusqu'à son expiration), puis `sub` → compte relié → droits. Erreurs en JSON (`invalid_token`, `not_linked`, `forbidden`, `not_found`…), sans CORS ni redirection ; textes en français ou en anglais selon `Accept-Language`. Chaque action est notée dans le journal du serveur avec le nom du compte.

## Utilisateurs gérés par Kosmy Board

Un administrateur du Board peut donner l'accès à Calendy depuis le Board lui-même, avec un **rôle** et des **restrictions** propres à Calendy, ou le retirer (protocole `kosmy.board-users.v1`, voir la [spécification](https://github.com/PetitOursManu/Kosmy-Board/blob/main/docs/users-api.md)). Le Board crée alors le compte dans la liste des comptes admis (sans mot de passe : on entre par le Board), le met à jour ou le désactive.

- **Rôles** : **Administrateur** (le calendrier, et l'administration de Calendy depuis le Board : réglages et comptes) et **Membre** (le calendrier). Un compte relié avec le jeton est administrateur, un compte admis automatiquement est membre, tant que le Board n'a rien choisi d'autre.
- **Restrictions d'un membre**, appliquées par le serveur à chaque requête de sa session : **Lecture seule** (il consulte et exporte le calendrier, sans rien modifier : posts, événements, images, réglages, agent IA) et **Peut utiliser l'agent IA** (sinon, la discussion avec l'agent est refusée et son bouton n'est pas affiché).
- **Retirer l'accès** désactive le compte : il reste dans la liste (avec son rôle et ses restrictions), mais sa session cesse aussitôt, la connexion par le Board lui est refusée, et l'admin dans le Board aussi. Redonner l'accès depuis le Board le réactive.
- Garde-fous : on ne peut ni se retirer ses propres droits d'administration, ni retirer son propre accès, et Calendy garde toujours au moins un administrateur actif (`409` avec un message).
- À la connexion, l'ID token du Board porte le rôle et les restrictions (`kosmy_board_access`) : Calendy les applique et crée le compte s'il n'existe pas encore, même sans admission automatique. Sans cette revendication, rien ne change.
- Un compte est toujours reconnu par son `sub`, jamais par son e-mail : Calendy n'a pas de comptes hors de cette liste, il n'y a donc jamais de compte existant à relier par l'adresse. Une adresse déjà portée par un autre compte admis est refusée (`409`).
- Le jeton d'accès `CALENDY_TOKEN` garde l'accès complet, sans restriction.

Côté protocole : `GET /api/kosmy-board/users` (rôles, restrictions et comptes), `PUT` et `DELETE /api/kosmy-board/users/{sub}`, avec le même jeton du Board que l'admin (`htm` et `htu` propres à chaque requête) ; la personne qui agit (`sub` du jeton) doit être un administrateur actif de Calendy. Messages en français ou en anglais selon `Accept-Language`. Chaque création, mise à jour ou désactivation est notée dans le journal du serveur.

## Variables d'environnement

| Variable | Rôle | Défaut |
| --- | --- | --- |
| `PORT` | Port d'écoute | `3000` |
| `HOST` | Adresse d'écoute (`0.0.0.0` dans Docker) | `127.0.0.1` |
| `DATA_DIR` | Dossier de `data.json` | `./data` |
| `CALENDY_TOKEN` | Jeton d'accès à l'API (recommandé hors poste local) | aucun |
| `CALENDY_TZ` | Fuseau horaire des dates et heures des posts, utilisé pour passer les posts « Planifié » en « Publié » à l'échéance | `Europe/Paris` |
| `CALENDY_NO_SEED` | `1` pour ne pas charger `seed.json` au premier démarrage | non défini |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY` | Clés de l'agent IA, prioritaires sur celles saisies dans les réglages | aucune |
| `MOCKY_URL`, `MOCKY_API_KEY` | Adresse de Mocky et clé d'assistant (`mocky_ak_…`) pour les visuels, prioritaires sur les réglages | aucune |
| `CALENDY_HISTORIQUE_MAX` | Nombre d'actions gardées pour Annuler / Rétablir (`0` désactive l'annulation) | `100` |
| `CALENDY_PUBLIC_URL` | Adresse publique de Calendy, pour la connexion avec Kosmy Board | déduite de la requête |

Pour le connecteur : `CALENDY_URL` (défaut `http://127.0.0.1:3000`), `CALENDY_TOKEN` et `CALENDY_EXPORT_DIR`.

## Pour les développeurs

```bash
npm test                # 141 tests : API, photos, clonage, fusion, export Excel, connecteur MCP, historique, agent IA, visuels et exports Mocky, connexion, admin et utilisateurs Kosmy Board
npm run build:mcp       # régénère dist/calendy-mcp.js après un changement de mcp.js
npm run test:bundle     # relance les tests du connecteur sur le fichier empaqueté
```

API REST, sous `/api` (JSON, en-tête `Authorization: Bearer <jeton>` si un jeton est défini) :

| Route | Rôle |
| --- | --- |
| `GET /state` | Tout le calendrier (événements et posts) |
| `GET/POST /posts`, `GET/PUT/DELETE /posts/:id` | Posts (déplacer = `PUT` avec `datePublication`). Filtres de liste : `statut`, `du`, `au`, `q`, `eventId`, `archive` (`non` par défaut = sans les archives, `oui` = seulement les archives, `tous`), `theme` (archives d'un thème, sans tenir compte des majuscules ni des accents). `GET /state` renvoie tous les posts ; un post archivé porte `archive: { theme, depuis }` |
| `POST /posts/archiver` | Archive des posts : `{ "ids": [...], "theme": "Cuisine" }`. Sans `theme` : le thème actuel, sinon l'atelier, sinon l'événement, sinon « Sans thème ». Sur des posts déjà archivés, change le thème. Un post `planifie` repasse `valide`. Répond `{ archives, posts }` |
| `POST /posts/desarchiver` | Ressort des posts archivés : `{ "ids": [...], "datePublication": "2027-03-12", "heure": "10:00" }` (date et heure facultatives). `400` si l'un d'eux n'est pas archivé. Répond `{ desarchives, posts }` |
| `GET /archives/themes` | Thèmes des archives : `[{ theme, total, prets, aValider }]` |
| `POST /posts/statut` | Change le statut de plusieurs posts : `{ "ids": [...], "statut": "valide" }`. Le statut `planifie` est refusé (400) pour un post dont la date et l'heure sont déjà passées ; un post `planifie` passe seul en `publie` à son échéance |
| `GET/POST /evenements`, `GET/PUT/DELETE /evenements/:id` | Événements (supprimer un événement détache ses posts, sans les supprimer) |
| `POST /posts/:id/cloner` | Copies d'un post : `{ "dates": ["2026-11-03", "2026-11-10"] }`. Une copie « idée à valider » par date (doublons ignorés, 60 maximum), photos copiées. Répond `201 { "clones": [...] }` |
| `POST /posts/fusionner` | Fusionne deux posts sans réseau en commun : `{ "ids": [a, b], "garder": a, "choix": { "description": b, "photo": b } }`. `garder` (le premier par défaut) conserve son identifiant ; l'autre est supprimé. Sans `choix` pour un champ, on prend la valeur du post gardé (ou de l'autre si le premier n'a rien) ; `choix.photo` peut valoir `"aucune"`. Statuts différents sans choix : `idee`. Répond `{ "post": {...}, "supprime": id }` |
| `POST /posts/:id/photo/meta`, `POST /posts/:id/photo/linkedin` | **Ajoute** une image à la suite des autres (corps = image JPEG ou PNG brute, 8 Mo maximum, `Content-Type: image/jpeg` ou `image/png`). 20 images au plus par visuel. Répond `201` avec le post |
| `PUT /posts/:id/photo/meta`, `PUT /posts/:id/photo/linkedin` | Même envoi, mais l'image **remplace toutes** celles du visuel (ancien comportement : une seule photo). Répond `200` |
| `GET/DELETE /posts/:id/photo/meta/:fichier` (idem `linkedin`) | Lit ou retire **une** image, désignée par son nom de fichier (champ `fichier` des `photos` du post) |
| `GET/DELETE /posts/:id/photo/meta` (idem `linkedin`) | Sans nom de fichier : lit la première image, ou retire **toutes** les images du visuel (`meta` = Instagram + Facebook) |
| `PUT /posts/:id/photo/meta/ordre` (idem `linkedin`) | Nouvel ordre : `{ "fichiers": ["nom1.jpg", "nom2.jpg"] }`, avec toutes les images du visuel, une fois chacune |
| `GET /historique`, `POST /historique/annuler`, `POST /historique/retablir` | État de l'historique, annuler ou rétablir la dernière action (corps JSON `{}`). `409` s'il n'y a rien à faire |
| `GET/PUT /reglages` | Réglages généraux : `{ "structure": "Nom affiché" }` (80 caractères au plus, vide par défaut) |
| `GET/PUT /agent/reglages` | Réglages de l'agent, sans jamais renvoyer les clés. `PUT` partiel ; `cles: { "anthropic": null }` retire une clé |
| `GET /agent/modeles?fournisseur=` | Modèles proposés (`anthropic` ou `openrouter`) |
| `POST /agent/tester` | Vérifie la clé et le modèle enregistrés |
| `POST /agent/message` | Échange avec l'agent : `{ "messages": [...], "contexte": {...} }`. Répond `{ reponse, actions, confirmations, formulaire }` |
| `POST /agent/confirmer` | Confirme ou refuse une suppression ou une fusion : `{ "id": "...", "accepter": true }` |
| `GET/PUT /mocky/reglages`, `POST /mocky/tester`, `GET /mocky/modeles` | Réglages Mocky (adresse, clé jamais renvoyée, modèle par défaut, `themes: [{ theme, modele }]`, `evenements: { id: modele }`), test de connexion, modèles de projet du compte Mocky |
| `POST /posts/:id/mocky` | Lance un visuel : `{ "visuel": "meta" \| "linkedin", "action": "creer" \| "modifier" \| "reprendre", "modele": "…", "instruction": "…" }`. Répond `202` avec la tâche ; `409` si Mocky travaille déjà |
| `GET /mocky/taches`, `GET /mocky/taches/:id` | Suivi des tâches : `etat` = `en_cours`, `fini` ou `echec`, `etape`, `message` |
| `GET /posts/:id/mocky/modele` | Le modèle que les règles choisissent pour ce post : `{ modele, raison }` |
| `GET /posts/:id/canva/meta` (idem `linkedin`) | Télécharge le fichier Canva (.pptx) du visuel Mocky |
| `GET /export.xlsx` | Export Excel : `statuts` (`valide,planifie,publie` par défaut, ou `all`), `du`, `au`, `photos=0` pour exclure les photos |
| `GET /health` | Contrôle de santé, sans jeton |
| `GET /session` | Qui est connecté : `{ acces: "jeton" \| "kosmy" \| "ouvert", compte, kosmyBoard }` (pour une session Kosmy Board, `compte` donne aussi `role`, `actif` et `restrictions`) |
| `GET /kosmy-board/etat` | Sans jeton : `{ actif }`, la connexion par Kosmy Board est-elle proposée |
| `GET/PUT /kosmy-board/reglages` | Jeton seulement. Émetteur, identifiant client, secret (jamais renvoyé ; vide = inchangé, `null` = retiré), `admissionAuto`, adresses de retour et de lancement, comptes admis |
| `POST /kosmy-board/relier` | Jeton seulement. Répond `{ url }` : l'adresse du Board où envoyer le navigateur pour relier un compte |
| `POST /kosmy-board/retirer` | Jeton seulement : `{ "sub": "…", "jeton": "…" }` (le jeton est redemandé) |
| `POST /kosmy-board/deconnexion` | Ferme la session ouverte par Kosmy Board |
| `GET/POST /mocky/envois`, `DELETE /mocky/envois/:id` | Clés d'envoi des Mocky autorisés. Une clé d'envoi n'ouvre que `GET/POST /posts`, `GET/PUT /posts/:id` et l'envoi d'images, sur les posts venus de Mocky |
| `GET /kosmy-board/admin`, `GET/POST /kosmy-board/admin/{section}` | Admin dans Kosmy Board : jeton du Board seulement (pas `CALENDY_TOKEN` ni la session), voir « Admin dans Kosmy Board » |
| `GET /kosmy-board/users`, `PUT/DELETE /kosmy-board/users/{sub}` | Utilisateurs gérés par Kosmy Board : jeton du Board seulement, voir « Utilisateurs gérés par Kosmy Board » |

Hors de `/api` : `GET /auth/kosmy-board/login` (accepte `iss` et `target_link_uri`) et `GET /auth/kosmy-board/callback`.

Le serveur refuse les requêtes dont l'en-tête `Origin` n'est pas son propre hôte, et celles dont le `Content-Type` n'est pas `application/json`, ce qui bloque les appels d'un autre site depuis le navigateur. La page est servie avec une politique de sécurité qui n'autorise aucune ressource externe.

## Licences

La police Atkinson Hyperlegible (Braille Institute) est intégrée à la page sous licence SIL Open Font License 1.1.
