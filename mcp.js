#!/usr/bin/env node
'use strict';
/**
 * Connecteur MCP de Calendy : permet à Claude Desktop de piloter le calendrier.
 *
 * C'est un pont : il parle MCP (stdio) à Claude Desktop et appelle l'API REST de Calendy,
 * que celle-ci tourne sur ce poste ou sur un serveur distant.
 *
 * Variables d'environnement :
 *   CALENDY_URL         adresse de Calendy (défaut http://127.0.0.1:3000)
 *   CALENDY_TOKEN       jeton d'accès, si le serveur en exige un
 *   CALENDY_EXPORT_DIR  dossier où enregistrer les fichiers Excel (défaut : Téléchargements)
 *
 * Attention : sur stdout ne circule que du protocole MCP. Tout message de diagnostic va sur stderr.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');

const BASE_URL = (process.env.CALENDY_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
// Espaces et guillemets en trop retirés, comme côté serveur (un retour à la ligne rendrait l'en-tête invalide).
const TOKEN = (process.env.CALENDY_TOKEN || '').trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim();

/* ------------------------------------------------------------------ */
/* Appels à l'API                                                     */
/* ------------------------------------------------------------------ */

async function call(method, route, body, { raw = false, contentType = null } = {}) {
  const headers = {};
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const binaire = Buffer.isBuffer(body); // photo : image brute
  if (body !== undefined) headers['Content-Type'] = binaire ? contentType : 'application/json';
  let res;
  try {
    res = await fetch(BASE_URL + route, {
      method,
      headers,
      body: body === undefined ? undefined : binaire ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new Error(
      `Calendy est injoignable à l'adresse ${BASE_URL} (${err.cause?.code || err.message}). ` +
        'Vérifie que le serveur tourne et que CALENDY_URL est correct.',
    );
  }
  if (res.status === 401) throw new Error('Jeton refusé : vérifie CALENDY_TOKEN dans la configuration du connecteur.');
  if (raw && res.ok) return res;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* réponse non JSON */
  }
  if (!res.ok) throw new Error((data && data.error) || `Erreur ${res.status} de Calendy.`);
  return data;
}

const query = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

const ok = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });
const safe = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (err) {
    return fail(err.message);
  }
};

/* ------------------------------------------------------------------ */
/* Schémas                                                            */
/* ------------------------------------------------------------------ */

const STATUTS = ['idee', 'valide', 'planifie', 'refuse', 'publie'];
const RESEAUX = ['Instagram', 'Facebook', 'LinkedIn'];
const dateSchema = (label) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'format AAAA-MM-JJ').describe(label);

const champsPost = {
  titre: z.string().min(1).max(200).describe('Titre court du post (il sert à le repérer dans le calendrier).'),
  datePublication: dateSchema('Date de publication, au format AAAA-MM-JJ.'),
  plateformes: z.array(z.enum(RESEAUX)).min(1).describe('Réseaux visés : Instagram, Facebook, LinkedIn.'),
  heure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'format HH:MM').optional().describe('Heure de publication conseillée, au format HH:MM.'),
  description: z.string().max(5000).optional().describe('Légende du post, prête à publier (avec ses emojis éventuels), sans les hashtags.'),
  hashtags: z.union([z.string(), z.array(z.string())]).optional().describe('Hashtags, séparés par des espaces (ex. "#ESAT #Handicap").'),
  imageIdee: z.string().max(1000).optional().describe("Idée d'image ou de photo à prévoir, décrite en une phrase."),
  eventId: z.string().nullable().optional().describe("Identifiant de l'événement lié (voir lister_evenements). null pour détacher."),
  atelier: z.string().max(200).optional().describe('Atelier ou thème : Cuisine, Service en salle, Espaces verts, Industrie, Logistique, Encadrants, Transversal…'),
  angle: z.string().max(1000).optional().describe('Angle éditorial du post, en une phrase.'),
  vigilance: z.string().max(2000).optional().describe("Point de vigilance à vérifier avant publication (droit à l'image, sujet sensible, accord d'une entreprise partenaire…)."),
  lienCanva: z.string().max(500).optional().describe('Lien public du projet Canva du post (https://…). Chaîne vide pour le retirer.'),
};

/* ------------------------------------------------------------------ */
/* Serveur MCP                                                        */
/* ------------------------------------------------------------------ */

const INSTRUCTIONS = `Calendy est le calendrier éditorial des réseaux sociaux de l'ESAT Elisa 30 (restaurant Chez Elisa30, ateliers cuisine, service en salle, espaces verts, industrie, logistique).
Tu proposes des idées de posts ; c'est l'utilisateur qui décide lesquels sont retenus.
- Commence par apercu pour voir l'état du calendrier, puis lister_evenements avant d'en créer un (évite les doublons).
- Rattache chaque post à son événement (eventId) quand il y en a un ; sinon laisse vide (contenu « coulisses »).
- Crée toujours les posts avec le statut « idee » (c'est le défaut). Ne passe un post à « valide », « planifie » ou « refuse » que si l'utilisateur le demande explicitement.
- Planifier : le statut « planifie » signifie validé et programmé. Calendy passe lui-même le post en « publie » dès que sa date (et son heure, si elle est renseignée) est atteinte ; sans heure, dès le matin du jour prévu. Calendy ne publie rien sur les réseaux, il met seulement le statut à jour. Un post dont la date est déjà passée ne peut pas être planifié : propose-lui « publie » ou une nouvelle date (deplacer_post).
- description = légende prête à publier, sans hashtags ; hashtags à part ; imageIdee = description de la photo à prévoir.
- Déplacer (deplacer_post), cloner (cloner_post) et fusionner (fusionner_posts) des posts : seulement sur demande de l'utilisateur. Une copie est toujours « idee ». Avant de fusionner deux posts qui diffèrent, montre-lui les deux textes et demande lequel garder : le post écarté est supprimé.
- Images : facultatives. Chaque visuel (Instagram + Facebook partagent les mêmes, LinkedIn a les siennes) peut avoir plusieurs images, dans un ordre précis : c'est un carrousel (20 images au maximum par visuel). Tu ne crées pas d'image : tu n'en joins une (ajouter_photo, une fois par image, dans l'ordre voulu) que si l'utilisateur t'indique le fichier sur son ordinateur. retirer_photo retire une image (numero) ou tout le visuel (toutes). telecharger_photo enregistre sur cet ordinateur les images déjà jointes à un post.
- Sujets sensibles (santé mentale, handicap psychique) : message centré sur le travail et la fierté collective, jamais de diagnostic ni de personne identifiable, et mets un point de vigilance qui demande une validation avant publication. Ne nomme pas une entreprise partenaire sans son accord.`;

const server = new McpServer({ name: 'calendy', version: '1.0.0' }, { instructions: INSTRUCTIONS });

const lecture = { readOnlyHint: true, openWorldHint: false };
const ecriture = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

function resumePost(p, evenements) {
  const ev = p.eventId ? evenements.find((e) => e.id === p.eventId) : null;
  return {
    id: p.id,
    date: p.datePublication,
    heure: p.heure || null,
    titre: p.titre,
    reseaux: p.plateformes,
    statut: p.statut,
    evenement: ev ? ev.nom : null,
    ...(p.archive ? { archive: p.archive.theme } : {}),
  };
}

server.registerTool(
  'apercu',
  {
    title: 'Aperçu du calendrier',
    description:
      "État général du calendrier : nombre de posts par statut, posts en attente de validation, prochains posts validés ou planifiés, événements à venir qui n'ont encore aucun post, nombre de posts archivés. À appeler en premier.",
    inputSchema: {},
    annotations: lecture,
  },
  safe(async () => {
    const { posts: tous, evenements } = await call('GET', '/api/state');
    const posts = tous.filter((p) => !p.archive); // les archives ne sont pas au calendrier
    const today = new Date().toISOString().slice(0, 10);
    const parStatut = Object.fromEntries(STATUTS.map((s) => [s, posts.filter((p) => p.statut === s).length]));
    return ok({
      aujourdhui: today,
      totalPosts: posts.length,
      parStatut,
      postsArchives: tous.length - posts.length,
      aValider: posts.filter((p) => p.statut === 'idee').map((p) => resumePost(p, evenements)),
      prochainsPostsValides: posts
        .filter((p) => (p.statut === 'valide' || p.statut === 'planifie') && p.datePublication >= today)
        .slice(0, 8)
        .map((p) => resumePost(p, evenements)),
      evenementsAVenirSansPost: evenements
        .filter((e) => e.dateFin >= today && !posts.some((p) => p.eventId === e.id))
        .map((e) => ({ id: e.id, nom: e.nom, du: e.dateDebut, au: e.dateFin })),
    });
  }),
);

server.registerTool(
  'lister_posts',
  {
    title: 'Lister les posts',
    description:
      'Liste les posts du calendrier, triés par date. Filtres facultatifs : statuts, période, mot à chercher, archives. Renvoie un résumé par post ; utilise lire_post pour le texte complet.',
    inputSchema: {
      archive: z.enum(['non', 'oui', 'tous']).optional().describe('non (par défaut) = posts du calendrier, oui = seulement les posts archivés (mis de côté), tous = les deux.'),
      theme: z.string().optional().describe('Thème d’archive : ne garde que les archives de ce thème.'),
      statuts: z.array(z.enum(STATUTS)).optional().describe('idee = à valider, valide, planifie, refuse, publie. Par défaut : tous.'),
      du: dateSchema('Date de publication minimale (incluse).').optional(),
      au: dateSchema('Date de publication maximale (incluse).').optional(),
      recherche: z.string().optional().describe('Mot ou expression à chercher dans les textes du post.'),
      detail: z.boolean().optional().describe('true pour renvoyer les posts complets (légende, hashtags…) au lieu du résumé.'),
    },
    annotations: lecture,
  },
  safe(async ({ statuts, du, au, recherche, detail, archive, theme }) => {
    const [posts, evenements] = await Promise.all([
      call('GET', `/api/posts${query({ statut: statuts && statuts.join(','), du, au, q: recherche, archive, theme })}`),
      call('GET', '/api/evenements'),
    ]);
    return ok({ nombre: posts.length, posts: detail ? posts : posts.map((p) => resumePost(p, evenements)) });
  }),
);

server.registerTool(
  'lire_post',
  {
    title: 'Lire un post',
    description: "Renvoie toutes les informations d'un post (légende, hashtags, idée d'image, vigilance) avec l'événement lié et son explication.",
    inputSchema: { id: z.string().describe('Identifiant du post (voir lister_posts).') },
    annotations: lecture,
  },
  safe(async ({ id }) => ok(await call('GET', `/api/posts/${encodeURIComponent(id)}`))),
);

server.registerTool(
  'creer_post',
  {
    title: 'Créer un post',
    description:
      "Ajoute un post au calendrier. Sans statut précisé, il est créé « idee » : une idée que l'utilisateur validera ou refusera. Ne le valide pas de ta propre initiative.",
    inputSchema: { ...champsPost, statut: z.enum(STATUTS).optional().describe('Par défaut idee (à valider).') },
    annotations: ecriture,
  },
  safe(async (args) => ok(await call('POST', '/api/posts', args))),
);

server.registerTool(
  'modifier_post',
  {
    title: 'Modifier un post',
    description: "Modifie un post existant : seuls les champs fournis changent. Pour changer uniquement le statut, préfère changer_statut.",
    inputSchema: {
      id: z.string().describe('Identifiant du post.'),
      ...Object.fromEntries(Object.entries(champsPost).map(([k, v]) => [k, v.optional()])),
      statut: z.enum(STATUTS).optional(),
    },
    annotations: { ...ecriture, idempotentHint: true },
  },
  safe(async ({ id, ...champs }) => ok(await call('PUT', `/api/posts/${encodeURIComponent(id)}`, champs))),
);

server.registerTool(
  'deplacer_post',
  {
    title: 'Déplacer un post à une autre date',
    description:
      "Change la date de publication d'un post (et, si demandé, son heure). Le statut et le reste du post ne changent pas. À n'utiliser que sur demande de l'utilisateur.",
    inputSchema: {
      id: z.string().describe('Identifiant du post.'),
      datePublication: dateSchema('Nouvelle date de publication, au format AAAA-MM-JJ.'),
      heure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'format HH:MM').optional().describe('Nouvelle heure, au format HH:MM. Omettre pour garder l’heure actuelle.'),
    },
    annotations: { ...ecriture, idempotentHint: true },
  },
  safe(async ({ id, ...champs }) => {
    const post = await call('PUT', `/api/posts/${encodeURIComponent(id)}`, champs);
    return ok({ id: post.id, titre: post.titre, date: post.datePublication, heure: post.heure || null, statut: post.statut });
  }),
);

server.registerTool(
  'cloner_post',
  {
    title: 'Cloner un post sur d’autres dates',
    description:
      "Crée une copie du post (texte, hashtags, événement, photos) pour chaque date demandée. Les copies sont toujours créées « idee » (à valider), même si l'original est validé ou publié ; l'original ne change pas. À n'utiliser que sur demande de l'utilisateur.",
    inputSchema: {
      id: z.string().describe('Identifiant du post à copier.'),
      dates: z.array(dateSchema('Date de publication d’une copie, AAAA-MM-JJ.')).min(1).max(60).describe('Une date par copie à créer.'),
    },
    annotations: ecriture,
  },
  safe(async ({ id, dates }) => {
    const { clones } = await call('POST', `/api/posts/${encodeURIComponent(id)}/cloner`, { dates });
    return ok({ nombre: clones.length, copies: clones.map((c) => ({ id: c.id, date: c.datePublication, titre: c.titre, statut: c.statut })) });
  }),
);

const choixFusion = z.string().describe('Identifiant de celui des deux posts dont on reprend la valeur.');
server.registerTool(
  'fusionner_posts',
  {
    title: 'Fusionner deux posts (ex. Instagram + Facebook)',
    description:
      "Fusionne deux posts qui n'ont aucun réseau en commun (typiquement un post Instagram et un post Facebook) en un seul, prévu sur les réseaux des deux. Le premier post garde son identifiant (ou celui de `garder`) ; l'autre est supprimé, définitivement. Par défaut chaque champ vient du post gardé, ou de l'autre quand le post gardé n'a rien ; `choix` permet de désigner l'autre post pour un champ. Si les statuts diffèrent, le résultat repart « idee » sauf choix contraire. À n'utiliser que sur demande explicite de l'utilisateur, après lui avoir montré les deux posts s'ils diffèrent.",
    inputSchema: {
      ids: z.array(z.string()).length(2).describe('Identifiants des deux posts à fusionner.'),
      garder: z.string().optional().describe('Identifiant du post qui sert de base et garde son identifiant. Par défaut : le premier de ids.'),
      choix: z
        .object({
          titre: choixFusion.optional(),
          datePublication: choixFusion.optional(),
          heure: choixFusion.optional(),
          description: choixFusion.optional(),
          hashtags: choixFusion.optional(),
          imageIdee: choixFusion.optional(),
          eventId: choixFusion.optional(),
          atelier: choixFusion.optional(),
          angle: choixFusion.optional(),
          vigilance: choixFusion.optional(),
          lienCanva: choixFusion.optional(),
          statut: choixFusion.optional(),
          photo: z.string().optional().describe("Images Instagram + Facebook : identifiant du post dont on garde toutes les images (carrousel entier, jamais mélangé avec l'autre), ou « aucune »."),
        })
        .optional()
        .describe('Champs pour lesquels on ne veut pas la valeur par défaut.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  safe(async ({ ids, garder, choix }) => {
    const { post, supprime } = await call('POST', '/api/posts/fusionner', { ids, garder, choix });
    return ok({ supprime, post: { id: post.id, titre: post.titre, date: post.datePublication, reseaux: post.plateformes, statut: post.statut, photos: post.photos } });
  }),
);

const VISUELS = { instagram_facebook: 'meta', linkedin: 'linkedin' };
const visuelSchema = z.enum(['instagram_facebook', 'linkedin']).describe('instagram_facebook = les images communes à Instagram et Facebook ; linkedin = les images de LinkedIn.');

/** Images d'un visuel, dans l'ordre. Accepte aussi l'ancien format d'un serveur pas encore mis à jour (une seule photo, ou aucune). */
function imagesDe(post, slot) {
  const v = post.photos && post.photos[slot];
  return Array.isArray(v) ? v : v ? [v] : [];
}

server.registerTool(
  'ajouter_photo',
  {
    title: 'Ajouter une image à un post',
    description:
      "Joint une image (JPEG ou PNG, 8 Mo maximum) à un post, à partir d'un fichier de cet ordinateur. Un visuel (Instagram + Facebook, ou LinkedIn) peut avoir plusieurs images, 20 au maximum : un carrousel. Par défaut l'image est ajoutée à la fin ; pour un carrousel, appelle l'outil une fois par image, dans l'ordre voulu. Avec remplacer: true, elle prend la place de toutes les images du visuel. Les images sont facultatives. À n'utiliser que si l'utilisateur indique le fichier à utiliser.",
    inputSchema: {
      id: z.string().describe('Identifiant du post.'),
      visuel: visuelSchema,
      chemin: z.string().describe('Chemin complet du fichier image sur cet ordinateur (.jpg, .jpeg ou .png).'),
      remplacer: z.boolean().optional().describe('true : remplace toutes les images du visuel par celle-ci. Par défaut : false (l’image est ajoutée à la suite).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  safe(async ({ id, visuel, chemin, remplacer }) => {
    const ext = path.extname(chemin).toLowerCase();
    const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' }[ext];
    if (!type) throw new Error('Format non pris en charge : utilise un fichier .jpg, .jpeg ou .png.');
    let buf;
    try {
      buf = fs.readFileSync(path.resolve(chemin));
    } catch {
      throw new Error(`Fichier introuvable ou illisible : ${chemin}`);
    }
    const base = `/api/posts/${encodeURIComponent(id)}/photo/${VISUELS[visuel]}`;
    const post = await call(remplacer ? 'PUT' : 'POST', base, buf, { contentType: type });
    return ok({ id: post.id, titre: post.titre, photos: post.photos });
  }),
);

server.registerTool(
  'retirer_photo',
  {
    title: 'Retirer une image d’un post',
    description:
      "Retire une image d'un post. Un visuel (Instagram + Facebook, ou LinkedIn) peut en avoir plusieurs : précise `numero` (position de l'image à partir de 1, dans l'ordre de lire_post) pour n'en retirer qu'une, ou `toutes: true` pour vider le visuel. Sans l'un ni l'autre, l'image n'est retirée que si le visuel n'en a qu'une. Le post lui-même est conservé. Sur demande de l'utilisateur uniquement.",
    inputSchema: {
      id: z.string().describe('Identifiant du post.'),
      visuel: visuelSchema,
      numero: z.number().int().min(1).optional().describe('Position (à partir de 1) de l’image à retirer, dans l’ordre du carrousel.'),
      toutes: z.boolean().optional().describe('true : retire toutes les images du visuel.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  safe(async ({ id, visuel, numero, toutes }) => {
    if (numero !== undefined && toutes) throw new Error('Choisis numero ou toutes, pas les deux.');
    const route = `/api/posts/${encodeURIComponent(id)}`;
    const liste = imagesDe(await call('GET', route), VISUELS[visuel]);
    const base = `${route}/photo/${VISUELS[visuel]}`;
    let post;
    if (numero !== undefined) {
      if (numero > liste.length) {
        throw new Error(liste.length ? `Ce visuel n'a que ${liste.length} image(s) : numero doit être compris entre 1 et ${liste.length}.` : "Ce visuel n'a aucune image.");
      }
      post = await call('DELETE', `${base}/${encodeURIComponent(liste[numero - 1].fichier)}`);
    } else {
      if (liste.length > 1 && !toutes) {
        throw new Error(`Ce visuel a ${liste.length} images : précise numero (de 1 à ${liste.length}) pour en retirer une, ou toutes: true pour les retirer toutes.`);
      }
      post = await call('DELETE', base);
    }
    return ok({ id: post.id, titre: post.titre, photos: post.photos });
  }),
);

/** Nom de fichier lisible, identique à celui de la page : 2026-11-23_titre-du-post_instagram-facebook.jpg (puis _1, _2… pour un carrousel). */
function nomFichierPhoto(post, slot, image, numero, total) {
  const slug = String(post.titre || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'post';
  const ext = image.type === 'image/png' ? 'png' : 'jpg';
  return `${post.datePublication}_${slug}_${slot === 'meta' ? 'instagram-facebook' : 'linkedin'}${total > 1 ? `_${numero}` : ''}.${ext}`;
}

server.registerTool(
  'telecharger_photo',
  {
    title: 'Télécharger les images d’un post',
    description:
      "Enregistre sur cet ordinateur les images jointes à un post (Instagram + Facebook, LinkedIn), telles qu'elles sont stockées dans Calendy. Pour un carrousel, toutes les images du visuel sont enregistrées, numérotées dans l'ordre (_1, _2…). Sans visuel précisé, tous les visuels du post sont enregistrés. Renvoie le chemin des fichiers.",
    inputSchema: {
      id: z.string().describe('Identifiant du post.'),
      visuel: visuelSchema.optional(),
      dossier: z.string().optional().describe('Dossier de destination. Par défaut : le dossier Téléchargements.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  safe(async ({ id, visuel, dossier }) => {
    const post = await call('GET', `/api/posts/${encodeURIComponent(id)}`);
    const slots = (visuel ? [VISUELS[visuel]] : Object.values(VISUELS)).filter((s) => imagesDe(post, s).length);
    if (!slots.length) throw new Error(visuel ? `Ce post n'a pas de photo pour le visuel ${visuel}.` : "Ce post n'a aucune photo jointe.");
    const dir = path.resolve(dossier || process.env.CALENDY_EXPORT_DIR || path.join(os.homedir(), 'Downloads'));
    fs.mkdirSync(dir, { recursive: true });
    const fichiers = [];
    for (const slot of slots) {
      const images = imagesDe(post, slot);
      for (const [i, image] of images.entries()) {
        const res = await call('GET', `/api/posts/${encodeURIComponent(id)}/photo/${slot}/${encodeURIComponent(image.fichier)}`, undefined, { raw: true });
        const nom = nomFichierPhoto(post, slot, image, i + 1, images.length);
        let cible = path.join(dir, nom);
        for (let n = 2; fs.existsSync(cible); n += 1) cible = path.join(dir, nom.replace(/(\.\w+)$/, `_${n}$1`));
        fs.writeFileSync(cible, Buffer.from(await res.arrayBuffer()));
        fichiers.push(cible);
      }
    }
    return ok({ id: post.id, titre: post.titre, fichiers });
  }),
);

server.registerTool(
  'changer_statut',
  {
    title: 'Changer le statut de posts',
    description:
      "Valide, planifie, refuse, publie ou remet « à valider » un ou plusieurs posts. « planifie » : le post passera tout seul en « publie » à sa date et son heure (refusé si elles sont déjà passées). À n'utiliser que sur demande explicite de l'utilisateur (« valide celui-ci », « planifie le post de jeudi », « refuse les deux Halloween »…).",
    inputSchema: {
      ids: z.array(z.string()).min(1).describe('Identifiants des posts.'),
      statut: z.enum(STATUTS).describe('idee = à valider, valide, planifie (passe seul en publie à échéance), refuse, publie.'),
    },
    annotations: { ...ecriture, idempotentHint: true },
  },
  safe(async ({ ids, statut }) => ok(await call('POST', '/api/posts/statut', { ids, statut }))),
);

server.registerTool(
  'archiver_posts',
  {
    title: 'Archiver des posts (les mettre de côté par thème)',
    description:
      "Range des posts dans les archives, par thème : ils sortent du calendrier, de « À valider » et de l'export, mais gardent leur texte, leurs images et leur statut (un « planifie » repasse « valide »). Les archives validées font une réserve prête à resservir, les idées archivées attendent d'être validées. Sur des posts déjà archivés, change leur thème. À n'utiliser que sur demande de l'utilisateur.",
    inputSchema: {
      ids: z.array(z.string()).min(1).describe('Identifiants des posts.'),
      theme: z.string().max(100).optional().describe('Thème de rangement (ex. « Cuisine »). Par défaut : l’atelier ou thème du post, sinon son événement.'),
    },
    annotations: { ...ecriture, idempotentHint: true },
  },
  safe(async ({ ids, theme }) => {
    const r = await call('POST', '/api/posts/archiver', { ids, theme });
    return ok({ archives: r.archives, posts: r.posts.map((p) => ({ id: p.id, titre: p.titre, theme: p.archive.theme, statut: p.statut })) });
  }),
);

server.registerTool(
  'lister_themes_archives',
  {
    title: 'Thèmes des archives',
    description: 'Liste les thèmes des posts archivés, avec pour chacun le nombre de posts prêts (validés) et à valider. Utilise lister_posts avec archive « oui » et theme pour voir les posts.',
    inputSchema: {},
    annotations: lecture,
  },
  safe(async () => ok(await call('GET', '/api/archives/themes'))),
);

server.registerTool(
  'ressortir_posts',
  {
    title: 'Ressortir des posts des archives',
    description:
      "Remet des posts archivés au calendrier, avec leur statut. Donne une nouvelle date (souvent nécessaire : l'ancienne est peut-être passée). À n'utiliser que sur demande de l'utilisateur.",
    inputSchema: {
      ids: z.array(z.string()).min(1).describe('Identifiants des posts archivés.'),
      datePublication: dateSchema('Nouvelle date de publication, AAAA-MM-JJ. Omettre pour garder l’ancienne.').optional(),
      heure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'format HH:MM').optional().describe('Nouvelle heure, HH:MM.'),
    },
    annotations: ecriture,
  },
  safe(async (args) => {
    const r = await call('POST', '/api/posts/desarchiver', args);
    return ok({ ressortis: r.desarchives, posts: r.posts.map((p) => ({ id: p.id, titre: p.titre, date: p.datePublication, statut: p.statut })) });
  }),
);

server.registerTool(
  'supprimer_post',
  {
    title: 'Supprimer un post',
    description: "Supprime définitivement un post. À n'utiliser que si l'utilisateur le demande ; pour écarter une idée, préfère le statut « refuse », ou archiver_posts pour la garder de côté.",
    inputSchema: { id: z.string().describe('Identifiant du post.') },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  safe(async ({ id }) => ok(await call('DELETE', `/api/posts/${encodeURIComponent(id)}`))),
);

server.registerTool(
  'lister_evenements',
  {
    title: 'Lister les événements',
    description:
      "Liste les événements (journées nationales, semaines thématiques, temps forts de l'ESAT…) avec leurs dates, leur explication et leur lien avec Elisa30. À consulter avant d'en créer un.",
    inputSchema: {
      du: dateSchema('Ne garder que les événements qui se terminent à partir de cette date.').optional(),
      au: dateSchema('Ne garder que les événements qui commencent au plus tard à cette date.').optional(),
    },
    annotations: lecture,
  },
  safe(async ({ du, au }) => ok(await call('GET', `/api/evenements${query({ du, au })}`))),
);

const champsEvenement = {
  nom: z.string().min(1).max(200).describe("Nom de l'événement (ex. « Semaine du Goût (37e édition) »)."),
  dateDebut: dateSchema('Premier jour, AAAA-MM-JJ.'),
  dateFin: dateSchema("Dernier jour, AAAA-MM-JJ. Omettre pour un événement d'un seul jour.").optional(),
  explication: z.string().max(3000).optional().describe("Ce qu'il faut savoir sur l'événement (« Ce qu'il faut savoir »)."),
  lienElisa30: z.string().max(2000).optional().describe("Lien avec l'ESAT Elisa 30 : pourquoi et comment s'en saisir."),
};

server.registerTool(
  'creer_evenement',
  {
    title: 'Créer un événement',
    description: "Ajoute un événement au calendrier. Vérifie avec lister_evenements qu'il n'existe pas déjà.",
    inputSchema: champsEvenement,
    annotations: ecriture,
  },
  safe(async (args) => ok(await call('POST', '/api/evenements', args))),
);

server.registerTool(
  'modifier_evenement',
  {
    title: 'Modifier un événement',
    description: 'Modifie un événement existant : seuls les champs fournis changent.',
    inputSchema: {
      id: z.string().describe("Identifiant de l'événement."),
      ...Object.fromEntries(Object.entries(champsEvenement).map(([k, v]) => [k, v.optional()])),
    },
    annotations: { ...ecriture, idempotentHint: true },
  },
  safe(async ({ id, ...champs }) => ok(await call('PUT', `/api/evenements/${encodeURIComponent(id)}`, champs))),
);

server.registerTool(
  'supprimer_evenement',
  {
    title: 'Supprimer un événement',
    description: "Supprime un événement. Les posts qui y étaient liés sont conservés, simplement détachés. À n'utiliser que sur demande de l'utilisateur.",
    inputSchema: { id: z.string().describe("Identifiant de l'événement.") },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  safe(async ({ id }) => ok(await call('DELETE', `/api/evenements/${encodeURIComponent(id)}`))),
);

server.registerTool(
  'exporter_excel',
  {
    title: 'Exporter en Excel',
    description:
      "Génère le fichier Excel du calendrier (feuilles « Calendrier éditorial » et « Événements ») et l'enregistre sur cet ordinateur. Par défaut, seuls les posts validés, planifiés ou publiés sont exportés. Renvoie le chemin du fichier.",
    inputSchema: {
      statuts: z.array(z.enum(STATUTS)).optional().describe('Statuts à inclure. Par défaut : valide, planifie et publie.'),
      du: dateSchema('Date de publication minimale (incluse).').optional(),
      au: dateSchema('Date de publication maximale (incluse).').optional(),
      avecPhotos: z.boolean().optional().describe('Inclure les photos des posts dans le fichier. Par défaut : oui (fichier plus lourd).'),
      dossier: z.string().optional().describe('Dossier de destination. Par défaut : le dossier Téléchargements.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  safe(async ({ statuts, du, au, dossier, avecPhotos }) => {
    const res = await call('GET', `/api/export.xlsx${query({ statuts: statuts && statuts.join(','), du, au, photos: avecPhotos === false ? '0' : undefined })}`, undefined, { raw: true });
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    const nom = m ? decodeURIComponent(m[1]) : 'Calendrier_editorial_Elisa30.xlsx';
    const dir = path.resolve(dossier || process.env.CALENDY_EXPORT_DIR || path.join(os.homedir(), 'Downloads'));
    fs.mkdirSync(dir, { recursive: true });
    let cible = path.join(dir, nom);
    for (let i = 2; fs.existsSync(cible); i += 1) cible = path.join(dir, nom.replace(/\.xlsx$/, `_${i}.xlsx`));
    fs.writeFileSync(cible, Buffer.from(await res.arrayBuffer()));
    return ok({ fichier: cible, posts: Number(res.headers.get('x-calendy-posts')) });
  }),
);

/* ------------------------------------------------------------------ */

async function main() {
  await server.connect(new StdioServerTransport());
  console.error(`Connecteur Calendy prêt (serveur : ${BASE_URL})`);
}

main().catch((err) => {
  console.error('Échec du démarrage du connecteur Calendy :', err);
  process.exit(1);
});
