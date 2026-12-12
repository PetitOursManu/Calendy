'use strict';
/**
 * Calendy — calendrier éditorial des réseaux sociaux (ESAT Elisa 30)
 *
 * Serveur Node sans framework :
 *   - API REST JSON sous /api (posts, événements, export Excel)
 *   - sert l'interface (public/index.html)
 *   - stockage dans un simple fichier data.json (sauvegarde .bak à chaque écriture)
 *
 * Variables d'environnement :
 *   PORT           port d'écoute (défaut 3000)
 *   HOST           adresse d'écoute (défaut 127.0.0.1 ; 0.0.0.0 dans Docker)
 *   DATA_DIR       dossier de stockage (défaut ./data)
 *   CALENDY_TOKEN  jeton d'accès à l'API (optionnel mais recommandé hors poste local)
 *   CALENDY_TZ     fuseau horaire des dates et heures des posts (défaut Europe/Paris) ; sert à passer
 *                  automatiquement les posts « Planifié » en « Publié » à leur échéance
 *   CALENDY_NO_SEED=1  ne pas charger seed.json au premier démarrage
 *   ANTHROPIC_API_KEY, OPENROUTER_API_KEY  clés de l'agent IA (prioritaires sur celles saisies dans les réglages)
 *   CALENDY_HISTORIQUE_MAX  nombre d'actions gardées pour Annuler / Rétablir (défaut 100 ; 0 désactive l'annulation)
 *   CALENDY_PUBLIC_URL  adresse publique de Calendy (par exemple https://calendy.mondomaine.fr), pour la connexion
 *                  avec Kosmy Board ; à défaut, elle est déduite de la requête (Host et X-Forwarded-Proto)
 *
 * Les photos des posts sont rangées dans DATA_DIR/images (à sauvegarder avec data.json).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const { creerAgent } = require('./agent.js');
const { creerMocky } = require('./mocky.js');
const { creerEnvoisMocky } = require('./envois-mocky.js');
const { creerKosmyBoard, OidcErreur, LOGIN_PATH, CALLBACK_PATH } = require('./kosmy-board.js');
const { creerAdminBoard, langueDe } = require('./kosmy-board-admin.js');
const { creerUtilisateursBoard, refusRestrictions } = require('./kosmy-board-users.js');
const { t, tn, guillemets, calendrier, jourDuMois, langueCourante, avecLangue, langueRequete } = require('./i18n.js');
const VERSION = require('./package.json').version;

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const HISTORIQUE_FILE = path.join(DATA_DIR, 'historique.json');
const REGLAGES_FILE = path.join(DATA_DIR, 'reglages.json');
const IMAGES_DIR = path.join(DATA_DIR, 'images');

/**
 * Nettoie un jeton : retire les espaces et retours à la ligne aux extrémités, puis une paire de
 * guillemets qui entourerait toute la valeur. Les hébergeurs (Coolify, fichiers .env…) laissent
 * parfois traîner ces caractères, invisibles à l'œil, qui rendaient le bon jeton « incorrect ».
 */
function nettoyerJeton(valeur) {
  let t = String(valeur ?? '').trim();
  const entoure = t.match(/^(["'])([\s\S]*)\1$/);
  if (entoure) t = entoure[2].trim();
  return t;
}

const TOKEN_BRUT = process.env.CALENDY_TOKEN || '';
const TOKEN = nettoyerJeton(TOKEN_BRUT);
const INDEX_FILE = path.join(__dirname, 'public', 'index.html');

const STATUTS = ['idee', 'valide', 'planifie', 'refuse', 'publie'];
const STATUT_LIBELLES = {
  idee: 'Idée à valider',
  valide: 'Validé',
  planifie: 'Planifié',
  refuse: 'Refusé',
  publie: 'Publié',
};
/** Le libellé d'un statut dans la langue de la requête. */
const libelleStatut = (s) => t(STATUT_LIBELLES[s]);
const libellesStatuts = () => Object.fromEntries(STATUTS.map((s) => [s, libelleStatut(s)]));
const PLATEFORMES = ['Instagram', 'Facebook', 'LinkedIn'];

/**
 * Fuseau horaire des dates et heures des posts (le serveur Docker tourne en UTC, l'ESAT est en France).
 * Sert à savoir quand un post « Planifié » arrive à échéance. Modifiable avec CALENDY_TZ.
 */
const FUSEAU = (() => {
  const voulu = process.env.CALENDY_TZ || 'Europe/Paris';
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: voulu });
    return voulu;
  } catch {
    console.warn(`CALENDY_TZ « ${voulu} » n'est pas un fuseau horaire valide : Europe/Paris utilisé à la place.`);
    return 'Europe/Paris';
  }
})();

/* ------------------------------------------------------------------ */
/* Erreurs et validation                                              */
/* ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function str(value, label, { max = 2000, required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new HttpError(400, t('Le champ {champ} doit être un texte.', { champ: guillemets(label) }));
  const v = value.replace(/\r\n?/g, '\n').trim();
  if (required && !v) throw new HttpError(400, t('Le champ {champ} est obligatoire.', { champ: guillemets(label) }));
  if (v.length > max) throw new HttpError(400, t('Le champ {champ} dépasse {max} caractères.', { champ: guillemets(label), max }));
  return v;
}

function date(value, label, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, t('Le champ {champ} est obligatoire (format AAAA-MM-JJ).', { champ: guillemets(label) }));
    return '';
  }
  if (!isValidDate(value)) throw new HttpError(400, t('{champ} doit être une date valide au format AAAA-MM-JJ.', { champ: guillemets(label) }));
  return value;
}

function heure(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new HttpError(400, t('« heure » doit être au format HH:MM (ex. 11:30).'));
  }
  return value;
}

/** Lien public vers le projet Canva du post : une adresse http(s), ou rien. */
function lienCanva(value) {
  const s = str(value, 'lienCanva', { max: 500 }).trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { throw new HttpError(400, t('lienCanva : colle l’adresse complète du lien Canva (https://…).')); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, t('lienCanva : le lien doit commencer par https://.'));
  return u.href;
}

function hashtags(value) {
  if (value === undefined || value === null || value === '') return '';
  const raw = Array.isArray(value) ? value.join(' ') : value;
  if (typeof raw !== 'string') throw new HttpError(400, t('Le champ « hashtags » doit être un texte ou une liste.'));
  const tokens = raw
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((x) => (x.startsWith('#') ? x : `#${x}`));
  const out = [...new Set(tokens)].join(' ');
  if (out.length > 1000) throw new HttpError(400, t('Le champ « hashtags » est trop long.'));
  return out;
}

function plateformes(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[+,;]/) : null;
  if (!list) throw new HttpError(400, t('Le champ « plateformes » doit être une liste (Instagram, Facebook, LinkedIn).'));
  const out = [];
  for (const item of list) {
    const name = String(item).trim();
    if (!name) continue;
    const canonical = PLATEFORMES.find((p) => p.toLowerCase() === name.toLowerCase());
    if (!canonical) throw new HttpError(400, t('Réseau inconnu : {nom}. Valeurs possibles : {valeurs}.', { nom: guillemets(name), valeurs: PLATEFORMES.join(', ') }));
    if (!out.includes(canonical)) out.push(canonical);
  }
  if (!out.length) throw new HttpError(400, t('Choisis au moins un réseau.'));
  return PLATEFORMES.filter((p) => out.includes(p));
}

function statut(value) {
  if (!STATUTS.includes(value)) {
    throw new HttpError(400, t('Statut invalide : {valeur}. Valeurs possibles : {valeurs}.', { valeur: guillemets(value), valeurs: STATUTS.join(', ') }));
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* Photos                                                             */
/* ------------------------------------------------------------------ */

// Des images facultatives par « visuel » : Instagram et Facebook partagent les mêmes, LinkedIn a les siennes.
// Chaque visuel est une liste ordonnée (une seule image = un post classique, plusieurs = un carrousel).
const PHOTO_SLOTS = ['meta', 'linkedin'];
const PHOTO_MAX = 8 * 1024 * 1024;
const PHOTOS_PAR_VISUEL = 20;

/** Reconnaît un JPEG ou un PNG d'après son contenu (pas d'après ce que dit le client) et lit ses dimensions. */
function lireImage(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { type: 'image/png', ext: 'png', largeur: buf.readUInt32BE(16), hauteur: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) { i += 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { type: 'image/jpeg', ext: 'jpg', hauteur: buf.readUInt16BE(i + 5), largeur: buf.readUInt16BE(i + 7) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

const photosVides = () => ({ meta: [], linkedin: [] });

/**
 * Ramène les photos d'un post à la forme { meta: [...], linkedin: [...] }.
 * Les anciennes données ne gardaient qu'une photo par visuel (un objet, ou null) : elle devient une liste d'une image.
 */
function normaliserPhotos(photos) {
  const out = photosVides();
  for (const slot of PHOTO_SLOTS) {
    const brut = photos && photos[slot];
    const liste = Array.isArray(brut) ? brut : brut ? [brut] : [];
    const vus = new Set();
    for (const f of liste) {
      if (f && typeof f.fichier === 'string' && /^[\w.-]+$/.test(f.fichier) && !vus.has(f.fichier)) {
        vus.add(f.fichier);
        out[slot].push(f);
      }
    }
  }
  return out;
}

/** Toutes les images d'un post, tous visuels confondus. */
const toutesLesPhotos = (photos) => {
  const p = normaliserPhotos(photos);
  return PHOTO_SLOTS.flatMap((slot) => p[slot]);
};

const cheminPhoto = (fichier) => path.join(IMAGES_DIR, path.basename(fichier));

function nomFichierUnique(id, slot, ext) {
  let fichier;
  do {
    fichier = `${id}-${slot}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
  } while (fs.existsSync(cheminPhoto(fichier)));
  return fichier;
}

function supprimerFichierPhoto(photo) {
  if (!photo) return;
  try {
    fs.unlinkSync(cheminPhoto(photo.fichier));
  } catch {
    /* déjà absent */
  }
}

function lireCorpsBrut(req, max) {
  // Préparé avant : les événements du flux ne s'exécutent pas dans la langue de la requête.
  const tropLourde = t('Photo trop lourde (maximum {n} Mo).', { n: Math.round(max / 1048576) });
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tropLourd = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > max * 4) return req.destroy(); // abus manifeste : on coupe
      if (size > max) tropLourd = true; // on laisse finir l'envoi pour pouvoir répondre proprement
      else chunks.push(c);
    });
    req.on('end', () => {
      if (tropLourd) reject(new HttpError(413, tropLourde));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

/**
 * Enregistre une image envoyée en corps brut. Par défaut elle est ajoutée à la fin des images du visuel (carrousel) ;
 * avec `remplacer`, elle prend la place de toutes les images du visuel.
 */
async function enregistrerPhoto(req, id, slot, { remplacer = false, meta } = {}) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'image/jpeg' && type !== 'image/png') {
    throw new HttpError(415, t('Content-Type image/jpeg ou image/png requis.'));
  }
  if (!db.posts.some((p) => p.id === id)) throw new HttpError(404, t('Post introuvable.'));
  const buf = await lireCorpsBrut(req, PHOTO_MAX);
  const info = lireImage(buf);
  if (!info || info.type !== type || !info.largeur || !info.hauteur || info.largeur > 20000 || info.hauteur > 20000) {
    throw new HttpError(400, t('Le fichier n’est pas une image JPEG ou PNG valide.'));
  }
  return avecHistorique(() => {
    const post = db.posts.find((p) => p.id === id);
    if (!post) throw new HttpError(404, t('Post introuvable.'));
    post.photos = normaliserPhotos(post.photos);
    if (!remplacer && post.photos[slot].length >= PHOTOS_PAR_VISUEL) {
      throw new HttpError(400, t('Maximum {n} images par visuel : retire-en une avant d’en ajouter une autre.', { n: PHOTOS_PAR_VISUEL }));
    }
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
    const fichier = nomFichierUnique(id, slot, info.ext);
    const tmp = `${cheminPhoto(fichier)}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, cheminPhoto(fichier));
    const anciennes = post.photos[slot];
    const nouvelle = { fichier, type: info.type, largeur: info.largeur, hauteur: info.hauteur, octets: buf.length };
    post.photos[slot] = remplacer ? [nouvelle] : [...anciennes, nouvelle];
    saveDb();
    return post;
  }, meta ? meta() : undefined);
}

/* ------------------------------------------------------------------ */
/* Stockage                                                           */
/* ------------------------------------------------------------------ */

let db = { evenements: [], posts: [] };

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
  if (fs.existsSync(DATA_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    db = {
      evenements: Array.isArray(parsed.evenements) ? parsed.evenements : [],
      posts: Array.isArray(parsed.posts) ? parsed.posts : [],
    };
    db.posts.forEach((p) => { p.photos = normaliserPhotos(p.photos); });
    return;
  }
  const seedFile = path.join(__dirname, 'seed.json');
  if (!process.env.CALENDY_NO_SEED && fs.existsSync(seedFile)) {
    db = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    db.posts.forEach((p) => { p.photos = normaliserPhotos(p.photos); });
    saveDb();
    console.log(`Premier démarrage : ${db.posts.length} posts et ${db.evenements.length} événements chargés depuis seed.json`);
  } else {
    saveDb();
  }
}

function saveDb() {
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, `${DATA_FILE}.bak`);
  fs.renameSync(tmp, DATA_FILE);
}

const newId = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;

/* ------------------------------------------------------------------ */
/* Réglages généraux                                                  */
/* ------------------------------------------------------------------ */

/** Nom de la structure qui utilise Calendy : vide par défaut, l'appli n'est liée à aucune organisation. */
function nomStructure() {
  try {
    const { structure } = JSON.parse(fs.readFileSync(REGLAGES_FILE, 'utf8'));
    return typeof structure === 'string' ? structure : '';
  } catch {
    return ''; // pas encore de réglages
  }
}

function modifierReglages(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, t('Corps JSON attendu.'));
  const structure = str(body.structure, 'structure', { max: 80 }).replace(/\s+/g, ' ');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${REGLAGES_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ structure }, null, 2), 'utf8');
  fs.renameSync(tmp, REGLAGES_FILE);
  return { structure };
}

/* ------------------------------------------------------------------ */
/* Historique global : Annuler / Rétablir, comme Ctrl+Z dans un traitement de texte */
/* ------------------------------------------------------------------ */

/*
 * Chaque modification, d'où qu'elle vienne (interface, agent IA, connecteur MCP), est mémorisée sous forme de différences.
 * Un fichier image retiré reste sur le disque tant qu'une entrée de l'historique peut le restaurer ; il n'est effacé
 * qu'au moment où plus rien ne peut y revenir (voir oublierEntrees). Fichier séparé : data.json et son .bak restent inchangés.
 */
const HISTORIQUE_MAX = (() => {
  const n = Number(process.env.CALENDY_HISTORIQUE_MAX);
  return process.env.CALENDY_HISTORIQUE_MAX !== undefined && Number.isInteger(n) && n >= 0 ? n : 100;
})();
let historique = { annuler: [], retablir: [] };
const cloneJson = (v) => JSON.parse(JSON.stringify(v));
const TYPES_HISTORIQUE = ['posts', 'evenements'];

function chargerHistorique() {
  try {
    const h = JSON.parse(fs.readFileSync(HISTORIQUE_FILE, 'utf8'));
    historique = { annuler: Array.isArray(h.annuler) ? h.annuler : [], retablir: Array.isArray(h.retablir) ? h.retablir : [] };
  } catch {
    historique = { annuler: [], retablir: [] }; // absent ou illisible : on repart d'un historique vide
  }
}

function enregistrerHistorique() {
  try {
    const tmp = `${HISTORIQUE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(historique), 'utf8');
    fs.renameSync(tmp, HISTORIQUE_FILE);
  } catch (err) {
    console.error('Historique non enregistré :', err.message); // la modification elle-même, déjà enregistrée, reste valable
  }
}

/** Les fichiers Canva (.pptx) des visuels Mocky d'un post : rangés avec les images, et gardés comme elles tant que l'historique s'en sert. */
const fichiersCanva = (element) =>
  element && element.mocky && element.mocky.visuels
    ? Object.values(element.mocky.visuels).map((v) => v && v.canva).filter((f) => typeof f === 'string' && /^[\w.-]+$/.test(f))
    : [];
const fichiersDe = (element) => (element ? [...toutesLesPhotos(element.photos).map((f) => f.fichier), ...fichiersCanva(element)] : []);
const fichiersEntree = (e) => e.posts.flatMap((c) => [...fichiersDe(c.avant), ...fichiersDe(c.apres)]);

/** Les entrées sorties de l'historique ne peuvent plus restaurer leurs images : on efface celles qui ne servent plus à rien. */
function oublierEntrees(entrees) {
  if (!entrees.length) return;
  const utiles = new Set([...db.posts.flatMap(fichiersDe), ...historique.annuler.flatMap(fichiersEntree), ...historique.retablir.flatMap(fichiersEntree)]);
  for (const fichier of new Set(entrees.flatMap(fichiersEntree))) if (!utiles.has(fichier)) supprimerFichierPhoto({ fichier });
}

const empreintes = (liste) => new Map(liste.map((x) => [x.id, JSON.stringify(x)]));

function differences(avant, liste) {
  const out = [];
  const presents = new Set();
  for (const x of liste) {
    presents.add(x.id);
    const texte = JSON.stringify(x);
    if (avant.get(x.id) !== texte) out.push({ id: x.id, avant: avant.has(x.id) ? JSON.parse(avant.get(x.id)) : null, apres: JSON.parse(texte) });
  }
  for (const [id, texte] of avant) if (!presents.has(id)) out.push({ id, avant: JSON.parse(texte), apres: null });
  return out;
}

/**
 * Le libellé d'une action de l'historique, dans la langue de la requête. Il est enregistré (en français) avec l'entrée,
 * et recalculé à la lecture pour une autre langue : l'entrée garde les posts et les événements d'avant et d'après.
 */
function decrireChangement(posts, evenements) {
  const titre = (c) => guillemets((c.apres || c.avant).titre);
  const nom = (c) => guillemets((c.apres || c.avant).nom);
  if (evenements.length === 1) {
    const c = evenements[0];
    const v = { nom: nom(c) };
    return !c.avant ? t('Création de l’événement {nom}', v) : !c.apres ? t('Suppression de l’événement {nom}', v) : t('Modification de l’événement {nom}', v);
  }
  if (evenements.length) return t('{n} événements modifiés', { n: evenements.length });
  const crees = posts.filter((c) => !c.avant);
  const supprimes = posts.filter((c) => !c.apres);
  const n = posts.length;
  if (posts.length === 2 && supprimes.length === 1 && !crees.length) return t('Fusion de {titre}', { titre: titre(posts.find((c) => c.apres)) });
  if (crees.length === posts.length && posts.length > 1) return t('Clonage ({n} copies)', { n });
  if (posts.length > 1 && posts.every((c) => c.avant && c.apres && !c.avant.archive && c.apres.archive)) return t('Archivage de {n} posts', { n });
  if (posts.length > 1 && posts.every((c) => c.avant && c.apres && c.avant.archive && !c.apres.archive)) return t('Retour de {n} posts au calendrier', { n });
  if (posts.length > 1) return t('{n} posts modifiés', { n });
  const c = posts[0];
  const v = { titre: titre(c) };
  if (!c.avant) return t('Création de {titre}', v);
  if (!c.apres) return t('Suppression de {titre}', v);
  if (!c.avant.archive && c.apres.archive) return t('Archivage de {titre}', v);
  if (c.avant.archive && !c.apres.archive) return t('Retour de {titre} au calendrier', v);
  if (c.avant.archive && c.apres.archive && c.avant.archive.theme !== c.apres.archive.theme) return t('Thème d’archive de {titre} : {theme}', { ...v, theme: c.apres.archive.theme });
  if (c.avant.datePublication !== c.apres.datePublication) return t('Déplacement de {titre}', v);
  if (c.avant.statut !== c.apres.statut) return t('Statut de {titre} : {statut}', { ...v, statut: libelleStatut(c.apres.statut) });
  if (JSON.stringify(c.avant.mocky) !== JSON.stringify(c.apres.mocky)) return t('Visuel Mocky de {titre}', v);
  if (JSON.stringify(c.avant.photos) !== JSON.stringify(c.apres.photos)) return t('Images de {titre}', v);
  return t('Modification de {titre}', v);
}

/**
 * Le libellé d'une entrée pour la personne qui lit : en français, celui enregistré (identique à ce qu'il a toujours
 * été) ; dans une autre langue, recalculé d'après ses différences, ou celui enregistré si l'entrée ne le permet pas.
 */
function libelleEntree(e) {
  if (langueCourante() === 'fr') return e.libelle;
  try {
    return decrireChangement(Array.isArray(e.posts) ? e.posts : [], Array.isArray(e.evenements) ? e.evenements : []);
  } catch {
    return e.libelle;
  }
}

/** Exécute une modification (fonction synchrone) et, si quelque chose a changé, l'ajoute à l'historique. */
function avecHistorique(fn, { source = 'manuel', groupe = null } = {}) {
  const avant = { posts: empreintes(db.posts), evenements: empreintes(db.evenements) };
  const resultat = fn();
  const posts = differences(avant.posts, db.posts);
  const evenements = differences(avant.evenements, db.evenements);
  if (posts.length || evenements.length) {
    // Le libellé enregistré reste en français, quelle que soit la langue de la personne : libelleEntree le traduit à la lecture.
    const libelle = avecLangue('fr', () => decrireChangement(posts, evenements));
    historique.annuler.push({ libelle, source, groupe, date: new Date().toISOString(), posts, evenements });
    const oubliees = historique.retablir.splice(0);
    while (historique.annuler.length > HISTORIQUE_MAX) oubliees.push(historique.annuler.shift());
    oublierEntrees(oubliees);
    enregistrerHistorique();
  }
  return resultat;
}

function etatHistorique() {
  const resume = (pile) => {
    if (!pile.length) return null;
    const e = pile[pile.length - 1];
    const n = e.groupe ? pile.filter((x) => x.groupe === e.groupe).length : 1;
    if (n <= 1) return { libelle: libelleEntree(e), source: e.source };
    const lot = e.source === 'envoi-mocky'
      ? t('Envoi de Mocky ({titre})', { titre: guillemets(((e.posts[0].apres || e.posts[0].avant) || {}).titre) })
      : t('{n} modifications de l’agent', { n });
    return { libelle: lot, source: e.source };
  };
  return { annuler: resume(historique.annuler), retablir: resume(historique.retablir) };
}

/** Annule ou rétablit la dernière action. Les modifications d'un même échange avec l'agent forment une seule action. */
function parcourirHistorique(depuis, vers, cote, verbe) {
  const pile = historique[depuis];
  if (!pile.length) throw new HttpError(409, verbe === 'annuler' ? t('Rien à annuler.') : t('Rien à rétablir.'));
  const resume = etatHistorique()[depuis];
  const lot = [pile.pop()];
  while (lot[0].groupe && pile.length && pile[pile.length - 1].groupe === lot[0].groupe) lot.push(pile.pop());
  const sauvegarde = { posts: [...db.posts], evenements: [...db.evenements] };
  try {
    for (const entree of lot) {
      for (const type of TYPES_HISTORIQUE) {
        for (const c of entree[type]) {
          const i = db[type].findIndex((x) => x.id === c.id);
          if (c[cote] === null) { if (i >= 0) db[type].splice(i, 1); }
          else if (i >= 0) db[type][i] = cloneJson(c[cote]);
          else db[type].push(cloneJson(c[cote]));
        }
      }
    }
    saveDb();
  } catch (err) {
    db.posts = sauvegarde.posts;
    db.evenements = sauvegarde.evenements;
    pile.push(...lot.reverse());
    throw err;
  }
  historique[vers].push(...lot);
  enregistrerHistorique();
  return { libelle: resume.libelle, historique: etatHistorique() };
}

const byDate = (a, b) =>
  (a.datePublication || '').localeCompare(b.datePublication || '') ||
  (a.heure || '').localeCompare(b.heure || '') ||
  (a.titre || '').localeCompare(b.titre || '');

/* ------------------------------------------------------------------ */
/* Événements                                                         */
/* ------------------------------------------------------------------ */

function cleanEvent(input, current = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, t('Corps JSON attendu.'));
  const out = current ? { ...current } : { explication: '', lienElisa30: '' };
  if (!current || has(input, 'nom')) out.nom = str(input.nom, 'nom', { required: true, max: 200 });
  if (!current || has(input, 'dateDebut')) out.dateDebut = date(input.dateDebut, 'dateDebut', { required: true });
  if (has(input, 'dateFin') || !current) out.dateFin = date(input.dateFin, 'dateFin') || out.dateDebut;
  if (!out.dateFin) out.dateFin = out.dateDebut;
  if (out.dateFin < out.dateDebut) throw new HttpError(400, t('La date de fin est avant la date de début.'));
  if (has(input, 'explication')) out.explication = str(input.explication, 'explication', { max: 3000 });
  if (has(input, 'lienElisa30')) out.lienElisa30 = str(input.lienElisa30, 'lienElisa30', { max: 2000 });
  return out;
}

/* ------------------------------------------------------------------ */
/* Planification : un post « Planifié » passe en « Publié » à l'échéance */
/* ------------------------------------------------------------------ */

/** Date (AAAA-MM-JJ) et heure (HH:MM) qu'il est, dans le fuseau de l'ESAT. */
function instantLocal(now = new Date()) {
  const parties = new Intl.DateTimeFormat('en-GB', {
    timeZone: FUSEAU, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const v = (type) => parties.find((p) => p.type === type).value;
  return { jour: `${v('year')}-${v('month')}-${v('day')}`, heure: `${v('hour')}:${v('minute')}` };
}

/**
 * L'échéance d'un post est sa date de publication, à son heure si elle est renseignée.
 * Sans heure, elle tombe dès le début du jour prévu.
 */
function echeanceAtteinte(post, now = new Date()) {
  const { jour, heure } = instantLocal(now);
  if (post.datePublication !== jour) return post.datePublication < jour;
  return !post.heure || post.heure <= heure;
}

const messageEcheancePassee = (titres) =>
  t('Planification impossible : la date et l’heure de {titres} sont déjà passées. Choisis une date à venir, ou le statut « Publié ».', { titres: titres.map(guillemets).join(', ') });

/** Passe en « Publié » les posts « Planifié » arrivés à échéance. Renvoie le nombre de posts basculés. */
function publierPostsEchus(now = new Date()) {
  const echus = db.posts.filter((p) => p.statut === 'planifie' && !p.archive && echeanceAtteinte(p, now));
  if (!echus.length) return 0;
  echus.forEach((p) => { p.statut = 'publie'; });
  try {
    saveDb();
  } catch (err) {
    echus.forEach((p) => { p.statut = 'planifie'; }); // la mémoire reste fidèle au fichier ; on réessaiera
    console.error('Publication automatique impossible (écriture du fichier de données) :', err.message);
    return 0;
  }
  console.log(`Publication automatique : ${echus.length} post(s) passé(s) en « Publié » (${echus.map((p) => p.id).join(', ')}).`);
  return echus.length;
}

/* ------------------------------------------------------------------ */
/* Posts                                                              */
/* ------------------------------------------------------------------ */

function cleanPost(input, current = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, t('Corps JSON attendu.'));
  const out = current
    ? { ...current }
    : {
        eventId: null,
        description: '',
        hashtags: '',
        imageIdee: '',
        heure: '',
        atelier: '',
        angle: '',
        vigilance: '',
        statut: 'idee',
        photos: photosVides(),
      };
  if (!current || has(input, 'titre')) out.titre = str(input.titre, 'titre', { required: true, max: 200 });
  if (!current || has(input, 'datePublication')) {
    out.datePublication = date(input.datePublication, 'datePublication', { required: true });
  }
  if (!current || has(input, 'plateformes')) out.plateformes = plateformes(input.plateformes);
  if (has(input, 'description')) out.description = str(input.description, 'description', { max: 5000 });
  if (has(input, 'hashtags')) out.hashtags = hashtags(input.hashtags);
  if (has(input, 'imageIdee')) out.imageIdee = str(input.imageIdee, 'imageIdee', { max: 1000 });
  if (has(input, 'heure')) out.heure = heure(input.heure);
  if (has(input, 'atelier')) out.atelier = str(input.atelier, 'atelier', { max: 200 });
  if (has(input, 'angle')) out.angle = str(input.angle, 'angle', { max: 1000 });
  if (has(input, 'vigilance')) out.vigilance = str(input.vigilance, 'vigilance', { max: 2000 });
  if (has(input, 'lienCanva')) out.lienCanva = lienCanva(input.lienCanva);
  if (has(input, 'statut')) out.statut = statut(input.statut);
  if (has(input, 'eventId')) {
    const id = input.eventId || null;
    if (id && !db.evenements.some((e) => e.id === id)) throw new HttpError(400, t('Événement introuvable : {id}', { id }));
    out.eventId = id;
  }
  // Un post archivé n'est plus au calendrier : il ne peut pas être publié tout seul.
  if (out.statut === 'planifie' && out.archive) throw new HttpError(400, messageArchivePlanifie([out.titre]));
  // Un post déjà arrivé à échéance serait publié aussitôt : on le refuse plutôt que de changer le statut en silence.
  if (out.statut === 'planifie' && echeanceAtteinte(out)) throw new HttpError(400, messageEcheancePassee([out.titre]));
  return out;
}

/**
 * `archive` : absent ou « non » = les posts du calendrier (sans les archives) ; « oui » = seulement les archives ;
 * « tous » = les deux. `theme` ne garde que les archives de ce thème (sans tenir compte des majuscules ni des accents).
 */
function filterPosts(query) {
  let list = db.posts;
  const archive = query.archive === undefined || query.archive === '' ? 'non' : String(query.archive);
  if (!['non', 'oui', 'tous'].includes(archive)) throw new HttpError(400, t('archive : valeurs possibles non, oui, tous.'));
  if (archive !== 'tous') list = list.filter((p) => Boolean(p.archive) === (archive === 'oui'));
  if (query.theme) {
    const cle = cleTheme(query.theme);
    list = list.filter((p) => p.archive && cleTheme(p.archive.theme) === cle);
  }
  if (query.statut) {
    const wanted = query.statut.split(',').map((s) => s.trim()).filter(Boolean);
    wanted.forEach(statut);
    list = list.filter((p) => wanted.includes(p.statut));
  }
  if (query.du) list = list.filter((p) => p.datePublication >= date(query.du, 'du'));
  if (query.au) list = list.filter((p) => p.datePublication <= date(query.au, 'au'));
  if (query.eventId) list = list.filter((p) => p.eventId === query.eventId);
  if (query.q) {
    const q = query.q.toLowerCase();
    list = list.filter((p) =>
      [p.titre, p.description, p.hashtags, p.imageIdee, p.atelier, p.angle, p.vigilance]
        .join('\n')
        .toLowerCase()
        .includes(q),
    );
  }
  return [...list].sort(byDate);
}

/* ------------------------------------------------------------------ */
/* Archives : les posts mis de côté, rangés par thème                 */
/* ------------------------------------------------------------------ */

// Un post archivé garde tout (texte, images, statut) mais sort du calendrier, de « À valider » et de l'export.
// Il porte `archive: { theme, depuis }`. Les validés font une réserve prête à servir, les idées attendent d'être validées.
const THEME_MAX = 100;
const cleTheme = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const messageArchivePlanifie = (titres) =>
  tn(titres.length, '{titres} est archivé : ressors-le des archives avec une date avant de le planifier.', '{titres} sont archivés : ressors-le des archives avec une date avant de le planifier.', { titres: titres.map(guillemets).join(', ') });

/** Le thème proposé quand on n'en donne pas : l'atelier ou thème du post, sinon son événement. */
function themeParDefaut(post) {
  if (post.atelier) return post.atelier.slice(0, THEME_MAX);
  const ev = post.eventId ? db.evenements.find((e) => e.id === post.eventId) : null;
  return ev ? ev.nom.slice(0, THEME_MAX) : 'Sans thème';
}

/** Retrouve un thème déjà utilisé qui s'écrit pareil (majuscules, accents) pour ne pas créer de doublon. */
function themeExistant(theme) {
  const cle = cleTheme(theme);
  const deja = db.posts.find((p) => p.archive && cleTheme(p.archive.theme) === cle);
  return deja ? deja.archive.theme : theme;
}

function postsDemandes(body) {
  if (!body || !Array.isArray(body.ids) || !body.ids.length) throw new HttpError(400, t('Champ « ids » (liste des posts) attendu.'));
  const ids = [...new Set(body.ids)];
  const inconnus = ids.filter((id) => !db.posts.some((p) => p.id === id));
  if (inconnus.length) throw new HttpError(404, t('Posts introuvables : {ids}', { ids: inconnus.join(', ') }));
  return ids.map((id) => db.posts.find((p) => p.id === id));
}

/**
 * Archive des posts : { ids, theme? }. Sans thème, chaque post garde le sien s'il est déjà archivé, sinon prend
 * son atelier ou son événement. Sur des posts déjà archivés, cela change simplement leur thème.
 * Un post « Planifié » repasse en « Validé » : il n'est plus prévu au calendrier.
 */
function archiverPosts(body) {
  const posts = postsDemandes(body);
  const demande = body.theme === undefined || body.theme === null ? '' : str(body.theme, 'theme', { max: THEME_MAX });
  const jour = instantLocal().jour;
  for (const p of posts) {
    const theme = themeExistant(demande || (p.archive && p.archive.theme) || themeParDefaut(p));
    p.archive = { theme, depuis: (p.archive && p.archive.depuis) || jour };
    if (p.statut === 'planifie') p.statut = 'valide';
  }
  saveDb();
  return { ok: true, archives: posts.length, posts };
}

/**
 * Ressort des posts des archives : { ids, datePublication?, heure? }. Ils retrouvent le calendrier avec leur statut ;
 * la date (et l'heure) donnée remplace l'ancienne, souvent passée.
 */
function desarchiverPosts(body) {
  const posts = postsDemandes(body);
  const nonArchives = posts.filter((p) => !p.archive);
  if (nonArchives.length) throw new HttpError(400, t('Pas dans les archives : {titres}.', { titres: nonArchives.map((p) => guillemets(p.titre)).join(', ') }));
  const nouvelleDate = date(body.datePublication, 'datePublication');
  const nouvelleHeure = has(body, 'heure') ? heure(body.heure) : null;
  for (const p of posts) {
    delete p.archive;
    if (nouvelleDate) p.datePublication = nouvelleDate;
    if (nouvelleHeure !== null) p.heure = nouvelleHeure;
  }
  saveDb();
  return { ok: true, desarchives: posts.length, posts };
}

/** Les thèmes des archives, avec combien de posts prêts (validés) et combien encore à valider. */
function themesArchives() {
  const themes = new Map();
  for (const p of db.posts) {
    if (!p.archive) continue;
    const t = themes.get(p.archive.theme) || { theme: p.archive.theme, total: 0, prets: 0, aValider: 0 };
    t.total += 1;
    if (p.statut === 'valide') t.prets += 1;
    if (p.statut === 'idee') t.aValider += 1;
    themes.set(p.archive.theme, t);
  }
  return [...themes.values()].sort((a, b) => a.theme.localeCompare(b.theme, 'fr'));
}

/* ------------------------------------------------------------------ */
/* Cloner et fusionner des posts                                      */
/* ------------------------------------------------------------------ */

const CLONE_MAX_DATES = 60;

/** Copie les fichiers photo d'un post pour son clone : chaque post garde ses propres fichiers, supprimer l'un ne touche pas l'autre. */
function copierPhotos(photos, idClone) {
  const out = photosVides();
  const crees = [];
  const source = normaliserPhotos(photos);
  for (const slot of PHOTO_SLOTS) {
    for (const f of source[slot]) {
      const fichier = nomFichierUnique(idClone, slot, (path.extname(f.fichier) || '.jpg').slice(1));
      try {
        fs.copyFileSync(cheminPhoto(f.fichier), cheminPhoto(fichier));
      } catch {
        continue; // fichier d'origine absent : le clone n'a simplement pas cette image
      }
      out[slot].push({ ...f, fichier });
      crees.push(fichier);
    }
  }
  return { photos: out, crees };
}

/** Les images copiées restent, mais ne sont plus « le visuel Mocky » du nouveau post. */
function retirerSourceMocky(photos) {
  for (const slot of PHOTO_SLOTS) photos[slot] = photos[slot].map(({ source: _s, ...f }) => f);
  return photos;
}

/** Une copie du post par date demandée. Les copies repartent en « idée à valider » : c'est l'utilisateur qui décide. */
function clonerPost(id, body) {
  const source = db.posts.find((p) => p.id === id);
  if (!source) throw new HttpError(404, t('Post introuvable.'));
  if (!body || !Array.isArray(body.dates) || !body.dates.length) {
    throw new HttpError(400, t('Champ « dates » attendu : une liste de dates au format AAAA-MM-JJ.'));
  }
  const dates = [...new Set(body.dates.map((d) => date(d, 'dates', { required: true })))].sort();
  if (dates.length > CLONE_MAX_DATES) throw new HttpError(400, t('Maximum {n} dates à la fois.', { n: CLONE_MAX_DATES }));
  const clones = [];
  const fichiers = [];
  try {
    for (const d of dates) {
      const idClone = newId('po');
      const { photos, crees } = copierPhotos(source.photos, idClone);
      fichiers.push(...crees);
      // Une copie n'est pas liée au projet Mocky de l'original : modifier son visuel ne doit pas toucher celui de l'autre post.
      // Elle n'est pas non plus archivée : cloner un post des archives, c'est en sortir une copie pour le calendrier.
      const { mocky: _projetMocky, envoiMocky: _envoi, archive: _archive, ...sansMocky } = source;
      clones.push({ ...sansMocky, id: idClone, datePublication: d, plateformes: [...source.plateformes], statut: 'idee', photos: retirerSourceMocky(photos) });
    }
    db.posts.push(...clones);
    saveDb();
  } catch (err) {
    db.posts = db.posts.filter((p) => !clones.includes(p));
    fichiers.forEach((f) => supprimerFichierPhoto({ fichier: f }));
    throw err;
  }
  return { status: 201, body: { clones } };
}

const CHAMPS_FUSION = ['titre', 'datePublication', 'heure', 'description', 'hashtags', 'imageIdee', 'eventId', 'atelier', 'angle', 'vigilance', 'lienCanva', 'statut'];
const estVide = (v) => v === undefined || v === null || v === '';

/**
 * Fusionne deux posts qui n'ont aucun réseau en commun (typiquement un Instagram et un Facebook) en un seul,
 * prévu sur l'union de leurs réseaux. Le post `garder` (le premier par défaut) conserve son identifiant, l'autre est supprimé.
 * Pour chaque champ, `choix[champ]` désigne le post dont on prend la valeur ; sans choix, on prend celle du post gardé,
 * ou celle de l'autre quand le post gardé n'a rien. `choix.photo` règle les images Instagram + Facebook : l'ensemble des images
 * du post indiqué (son id), ou « aucune ». Les images de deux posts ne sont jamais mélangées.
 * Si les statuts diffèrent et qu'aucun n'est choisi, le post fusionné repart en « idée à valider ».
 */
function fusionnerPosts(body) {
  if (!body || !Array.isArray(body.ids) || body.ids.length !== 2 || body.ids[0] === body.ids[1]) {
    throw new HttpError(400, t('Champ « ids » : indique exactement deux posts différents.'));
  }
  const [a, b] = body.ids.map((id) => {
    const p = db.posts.find((x) => x.id === id);
    if (!p) throw new HttpError(404, t('Post introuvable : {id}', { id }));
    return p;
  });
  const archives = [a, b].filter((p) => p.archive);
  if (archives.length) {
    const titres = archives.map((p) => guillemets(p.titre)).join(t(' et '));
    throw new HttpError(400, tn(archives.length, 'Fusion impossible : {titres} est dans les archives. Ressors-le d’abord.', 'Fusion impossible : {titres} sont dans les archives. Ressors-le d’abord.', { titres }));
  }
  const garderId = body.garder === undefined || body.garder === null ? a.id : body.garder;
  if (garderId !== a.id && garderId !== b.id) throw new HttpError(400, t('Champ « garder » : indique l’identifiant de l’un des deux posts.'));
  const base = garderId === a.id ? a : b;
  const autre = base === a ? b : a;

  const commun = base.plateformes.filter((n) => autre.plateformes.includes(n));
  if (commun.length) {
    throw new HttpError(400, t('Fusion impossible : les deux posts sont déjà prévus sur {reseaux}. Fusionne des posts qui n’ont aucun réseau en commun (par exemple un Instagram et un Facebook).', { reseaux: commun.join(t(' et ')) }));
  }

  const choix = body.choix === undefined || body.choix === null ? {} : body.choix;
  if (typeof choix !== 'object' || Array.isArray(choix)) throw new HttpError(400, t('Champ « choix » : un objet est attendu.'));
  const permis = [...CHAMPS_FUSION, 'photo'];
  for (const [cle, valeur] of Object.entries(choix)) {
    if (!permis.includes(cle)) throw new HttpError(400, t('Champ de fusion inconnu : {cle}. Valeurs possibles : {valeurs}.', { cle: guillemets(cle), valeurs: permis.join(', ') }));
    if (valeur !== a.id && valeur !== b.id && !(cle === 'photo' && valeur === 'aucune')) {
      throw new HttpError(400, cle === 'photo'
        ? t('choix.{cle} : indique l’identifiant de l’un des deux posts (ou « aucune »).', { cle })
        : t('choix.{cle} : indique l’identifiant de l’un des deux posts.', { cle }));
    }
  }
  const parId = (id) => (id === a.id ? a : b);

  const fusion = { ...base, plateformes: PLATEFORMES.filter((n) => base.plateformes.includes(n) || autre.plateformes.includes(n)) };
  for (const champ of CHAMPS_FUSION) {
    if (has(choix, champ)) fusion[champ] = parId(choix[champ])[champ];
    else if (estVide(base[champ]) && !estVide(autre[champ])) fusion[champ] = autre[champ];
  }
  if (!has(choix, 'statut') && base.statut !== autre.statut) fusion.statut = 'idee';

  const pb = normaliserPhotos(base.photos);
  const pa = normaliserPhotos(autre.photos);
  const photos = photosVides();
  if (has(choix, 'photo')) photos.meta = choix.photo === 'aucune' ? [] : normaliserPhotos(parId(choix.photo).photos).meta;
  else photos.meta = pb.meta.length ? pb.meta : pa.meta;
  photos.linkedin = pb.linkedin.length ? pb.linkedin : pa.linkedin;
  fusion.photos = photos;
  // Le lien Mocky suit les images gardées : un visuel dont le PNG a été écarté n'est plus celui du post.
  const lienMocky = base.mocky || autre.mocky;
  delete fusion.mocky;
  if (lienMocky && lienMocky.visuels) {
    const visuels = Object.fromEntries(Object.entries(lienMocky.visuels).filter(([slot, v]) => v && PHOTO_SLOTS.includes(slot) && photos[slot].some((f) => f.fichier === v.fichier)));
    if (Object.keys(visuels).length) fusion.mocky = { ...lienMocky, visuels };
  }

  // Les images écartées restent sur le disque tant que l'historique permet d'annuler la fusion.
  const avant = db.posts;
  db.posts = avant.filter((p) => p !== autre).map((p) => (p === base ? fusion : p));
  try {
    saveDb();
  } catch (err) {
    db.posts = avant;
    throw err;
  }
  return { post: fusion, supprime: autre.id };
}

/* ------------------------------------------------------------------ */
/* Export Excel                                                       */
/* ------------------------------------------------------------------ */

// Noms des mois et des jours : ceux de la langue de la requête (calendrier() dans i18n.js), français hors requête.
const parts = (iso) => iso.split('-').map(Number);
const utc = (iso) => {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d));
};

function jourDe(iso) {
  return calendrier().jours[utc(iso).getUTCDay()];
}

function jourMois(iso) {
  const [, m, d] = parts(iso);
  return `${jourDuMois(d)} ${calendrier().mois[m - 1]}`;
}

function dateLongue(iso) {
  return `${jourMois(iso)} ${parts(iso)[0]}`;
}

/**
 * « 12 octobre 2026 », « du 12 au 18 octobre 2026 », « du 30 octobre au 3 novembre 2026 » ;
 * en anglais « 12 October 2026 », « 12 to 18 October 2026 », « 30 October to 3 November 2026 ».
 */
function periodeFr(debut, fin) {
  if (!fin || fin === debut) return dateLongue(debut);
  const [y1, m1, d1] = parts(debut);
  const [y2, m2, d2] = parts(fin);
  const mois = calendrier().mois;
  const j1 = jourDuMois(d1);
  const finTexte = `${jourDuMois(d2)} ${mois[m2 - 1]} ${y2}`;
  const debutTexte = y1 === y2 && m1 === m2 ? j1 : y1 === y2 ? `${j1} ${mois[m1 - 1]}` : `${j1} ${mois[m1 - 1]} ${y1}`;
  return t('du {debut} au {fin}', { debut: debutTexte, fin: finTexte });
}

/** « S2 - 5 au 11 oct. » (en anglais « W2 - 5 to 11 Oct ») : semaines du lundi au dimanche, tronquées aux bornes du mois. */
function semaineLabel(iso) {
  const [y, m, d] = parts(iso);
  const day = utc(iso);
  const mondayOf = (dt) => {
    const out = new Date(dt);
    out.setUTCDate(out.getUTCDate() - ((out.getUTCDay() + 6) % 7));
    return out;
  };
  const monday = mondayOf(day);
  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const start = monday < first ? first : monday;
  const end = sunday > last ? last : sunday;
  const n = Math.round((monday - mondayOf(first)) / (7 * 86400000)) + 1;
  return t('S{n} - {debut} au {fin} {mois}', { n, debut: start.getUTCDate(), fin: end.getUTCDate(), mois: calendrier().moisCourts[m - 1] });
}

function excelDate(iso) {
  return utc(iso); // minuit UTC : ExcelJS l'écrit comme une date sans heure
}

const FONT = { name: 'Calibri', size: 11 };

const STATUT_COULEURS = {
  idee: 'FFFFF1C2',
  valide: 'FFD5EFD7',
  planifie: 'FFE3DDF4',
  refuse: 'FFF6D3D3',
  publie: 'FFD3E3F6',
};

function styleHeader(row) {
  row.height = 30;
  row.eachCell((cell) => {
    cell.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF0F2038' } } };
  });
}

/** Estimation (en points) de la hauteur d'une ligne dont le texte passe à la ligne, pour ne rien couper à côté d'une photo. */
function hauteurTexte(row, colonnes) {
  let lignes = 1;
  for (const [cle, largeur] of colonnes) {
    const texte = String(row.getCell(cle).value ?? '');
    const n = texte.split('\n').reduce((tot, para) => tot + Math.max(1, Math.ceil(para.length / largeur)), 0);
    lignes = Math.max(lignes, n);
  }
  return lignes * 15 + 6;
}

const EMU_PAR_PX = 9525;

/** Rangement des images d'un visuel dans sa cellule Excel : une image seule en plus grand, un carrousel en grille de miniatures. */
function grilleImages(n, largeurPx) {
  const marge = 4;
  if (n === 1) return { colonnes: 1, cote: 150, marge };
  const colonnes = n <= 4 ? 2 : n <= 9 ? 3 : 4;
  return { colonnes, cote: Math.floor((largeurPx - marge * (colonnes + 1)) / colonnes), marge };
}

async function buildWorkbook(posts, { photos = true } = {}) {
  const evById = new Map(db.evenements.map((e) => [e.id, e]));
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Calendy';
  const structure = nomStructure();
  wb.title = structure ? `${t('Calendrier éditorial')} — ${structure}` : t('Calendrier éditorial');
  wb.created = new Date();

  /* Feuille 1 : posts */
  // Colonnes photo seulement si au moins un post exporté en a une ; plus larges si un post a un carrousel.
  const imagesDe = (p, slot) => normaliserPhotos(p.photos)[slot];
  const maxImages = (slot) => posts.reduce((m, p) => Math.max(m, imagesDe(p, slot).length), 0);
  const avecPhotos = photos && (maxImages('meta') > 0 || maxImages('linkedin') > 0);
  const largeurPhoto = (slot) => (maxImages(slot) > 1 ? 34 : 24);
  const ws = wb.addWorksheet(t('Calendrier éditorial'), { views: [{ state: 'frozen', ySplit: 1, xSplit: 3 }] });
  ws.columns = [
    { header: t('Date de publication'), key: 'date', width: 16, style: { numFmt: 'dd/mm/yyyy' } },
    { header: t('Jour'), key: 'jour', width: 11 },
    { header: t('Heure'), key: 'heure', width: 8 },
    { header: t('Semaine'), key: 'semaine', width: 20 },
    { header: t('Réseau(x)'), key: 'reseaux', width: 22 },
    { header: t('Atelier / Thème'), key: 'atelier', width: 20 },
    { header: t('Titre'), key: 'titre', width: 38 },
    { header: t('Description / légende'), key: 'description', width: 70 },
    { header: 'Hashtags', key: 'hashtags', width: 34 },
    { header: t('Idée visuelle'), key: 'image', width: 40 },
    ...(avecPhotos
      ? [
          { header: t('Photo Instagram + Facebook'), key: 'photoMeta', width: largeurPhoto('meta') },
          { header: t('Photo LinkedIn'), key: 'photoLinkedin', width: largeurPhoto('linkedin') },
        ]
      : []),
    { header: t('Événement'), key: 'evenement', width: 30 },
    { header: t("Date de l'événement"), key: 'dateEvenement', width: 26 },
    { header: t("Explication de l'événement"), key: 'explication', width: 52 },
    { header: t('Angle du post'), key: 'angle', width: 40 },
    { header: t('Point de vigilance'), key: 'vigilance', width: 40 },
    { header: t('Statut'), key: 'statut', width: 15 },
    // En dernier : ajoutée après coup, elle ne décale aucune colonne d'un fichier qu'on a l'habitude de lire.
    { header: t('Lien Canva'), key: 'canva', width: 34 },
  ];
  styleHeader(ws.getRow(1));
  for (const p of posts) {
    const ev = p.eventId ? evById.get(p.eventId) : null;
    const row = ws.addRow({
      date: excelDate(p.datePublication),
      jour: jourDe(p.datePublication),
      heure: p.heure || '',
      semaine: semaineLabel(p.datePublication),
      reseaux: p.plateformes.join(' + '),
      atelier: p.atelier,
      titre: p.titre,
      description: p.description,
      hashtags: p.hashtags,
      image: p.imageIdee,
      evenement: ev ? ev.nom : '—',
      dateEvenement: ev ? periodeFr(ev.dateDebut, ev.dateFin) : '',
      explication: ev ? ev.explication : '',
      angle: p.angle,
      vigilance: p.vigilance,
      canva: p.lienCanva ? { text: t('Ouvrir dans Canva'), hyperlink: p.lienCanva } : '',
      statut: libelleStatut(p.statut),
    });
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell('date').alignment = { vertical: 'top', horizontal: 'left' };
    row.getCell('titre').font = { ...FONT, bold: true };
    row.getCell('statut').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: STATUT_COULEURS[p.statut] } };
    row.getCell('statut').font = { ...FONT, bold: true };
    if (p.lienCanva) row.getCell('canva').font = { ...FONT, color: { argb: 'FF2353B0' }, underline: true };

    if (avecPhotos) {
      const COLONNES_TEXTE = [['titre', 38], ['description', 70], ['hashtags', 34], ['image', 40], ['evenement', 30], ['explication', 52], ['angle', 40], ['vigilance', 40]];
      let hauteurPhoto = 0;
      for (const [slot, cle] of [['meta', 'photoMeta'], ['linkedin', 'photoLinkedin']]) {
        const lues = [];
        for (const ph of imagesDe(p, slot)) {
          try {
            lues.push({ ph, buffer: fs.readFileSync(cheminPhoto(ph.fichier)) });
          } catch {
            /* fichier manquant : on exporte le post sans cette image */
          }
        }
        if (!lues.length) continue;
        const colonne = ws.getColumn(cle);
        const { colonnes, cote, marge } = grilleImages(lues.length, Math.round(colonne.width * 7 + 5));
        let bas = 0;
        lues.forEach(({ ph, buffer }, i) => {
          const echelle = Math.min(cote / ph.largeur, cote / ph.hauteur, 1);
          const largeur = Math.round(ph.largeur * echelle);
          const hauteur = Math.round(ph.hauteur * echelle);
          const x = marge + (i % colonnes) * (cote + marge);
          const y = marge + Math.floor(i / colonnes) * (cote + marge);
          const imageId = wb.addImage({ buffer, extension: ph.type === 'image/png' ? 'png' : 'jpeg' });
          ws.addImage(imageId, {
            tl: { nativeCol: colonne.number - 1, nativeColOff: x * EMU_PAR_PX, nativeRow: row.number - 1, nativeRowOff: y * EMU_PAR_PX },
            ext: { width: largeur, height: hauteur },
            editAs: 'oneCell',
          });
          bas = Math.max(bas, y + hauteur);
        });
        hauteurPhoto = Math.max(hauteurPhoto, (bas + marge) * 0.75);
      }
      // Hauteurs fixes pour toutes les lignes : les photos restent ainsi ancrées à la bonne ligne dans Excel comme dans LibreOffice.
      // (Excel n'accepte pas de ligne plus haute que 409 points.)
      row.height = Math.min(409, Math.max(hauteurPhoto, hauteurTexte(row, COLONNES_TEXTE), 24));
    }
  }
  if (posts.length) ws.autoFilter = { from: 'A1', to: { row: 1, column: ws.columns.length } };
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  /* Feuille 2 : événements concernés par ces posts */
  const used = [...new Set(posts.map((p) => p.eventId).filter(Boolean))]
    .map((id) => evById.get(id))
    .filter(Boolean)
    .sort((a, b) => a.dateDebut.localeCompare(b.dateDebut) || a.nom.localeCompare(b.nom));
  const we = wb.addWorksheet(t('Événements'), { views: [{ state: 'frozen', ySplit: 1 }] });
  we.columns = [
    { header: t('Date(s)'), key: 'dates', width: 30 },
    { header: t('Événement'), key: 'nom', width: 38 },
    { header: t("Ce qu'il faut savoir"), key: 'explication', width: 70 },
    { header: t('Lien avec {structure}', { structure: structure || t('la structure') }), key: 'lien', width: 60 },
    { header: t('Posts prévus'), key: 'nb', width: 13 },
  ];
  styleHeader(we.getRow(1));
  for (const ev of used) {
    const row = we.addRow({
      dates: periodeFr(ev.dateDebut, ev.dateFin),
      nom: ev.nom,
      explication: ev.explication,
      lien: ev.lienElisa30,
      nb: posts.filter((p) => p.eventId === ev.id).length,
    });
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell('nom').font = { ...FONT, bold: true };
    row.getCell('nb').alignment = { vertical: 'top', horizontal: 'center' };
  }
  we.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  return wb.xlsx.writeBuffer();
}

/* ------------------------------------------------------------------ */
/* Routes                                                             */
/* ------------------------------------------------------------------ */

const routes = [];
const route = (method, pattern, handler, options = {}) => routes.push({ method, pattern, handler, ...options });

/** Normalise le résultat d'une route : le corps seul pour un appel interne (l'agent). */
async function appelerRoute(method, chemin, { body, query = {}, meta } = {}) {
  const r = routes.find((x) => x.method === method && x.pattern.test(chemin));
  if (!r) throw new HttpError(404, t('Route inconnue.'));
  const executer = () => r.handler({ params: chemin.match(r.pattern).slice(1), query, body });
  const resultat = await (method === 'GET' ? executer() : avecHistorique(executer, meta));
  return resultat && resultat.status && resultat.body !== undefined ? resultat.body : resultat;
}

// `mocky` est créé plus bas : l'agent le lit au moment de s'en servir.
const agent = creerAgent({ dataDir: DATA_DIR, HttpError, appelerRoute, instantLocal, nomStructure, mocky: () => mocky });

/* ------------------------------------------------------------------ */
/* Visuels Mocky                                                      */
/* ------------------------------------------------------------------ */

/**
 * Range ce que Mocky a fait dans le post : le PNG prend la place du précédent visuel Mocky de ce réseau
 * (ou se place en premier), le fichier Canva est gardé à côté. Une seule action de l'historique : Annuler revient au visuel d'avant.
 */
function appliquerVisuelMocky(postId, visuel, r) {
  const info = lireImage(r.png);
  if (!info || info.type !== 'image/png' || !info.largeur || !info.hauteur) throw new HttpError(424, t('Mocky n’a pas renvoyé une image PNG valide.'));
  if (r.png.length > PHOTO_MAX * 4) throw new HttpError(424, t('Le PNG reçu de Mocky est trop lourd.'));
  if (r.pptx.length < 4 || r.pptx.readUInt32BE(0) !== 0x504b0304) throw new HttpError(424, t('Le fichier Canva reçu de Mocky n’est pas un .pptx valide.'));
  const ecrits = [];
  const ecrire = (fichier, octets) => {
    const tmp = `${cheminPhoto(fichier)}.tmp`;
    fs.writeFileSync(tmp, octets);
    fs.renameSync(tmp, cheminPhoto(fichier));
    ecrits.push(fichier);
  };
  try {
    return avecHistorique(() => {
      const post = db.posts.find((p) => p.id === postId);
      if (!post) throw new HttpError(404, t('Ce post a été supprimé pendant que Mocky travaillait.'));
      post.photos = normaliserPhotos(post.photos);
      const ancien = post.mocky && post.mocky.visuels && post.mocky.visuels[visuel];
      const liste = post.photos[visuel];
      const place = ancien ? liste.findIndex((f) => f.fichier === ancien.fichier) : -1;
      if (place < 0 && liste.length >= PHOTOS_PAR_VISUEL) throw new HttpError(400, t('Maximum {n} images par visuel : retire-en une pour accueillir celle de Mocky.', { n: PHOTOS_PAR_VISUEL }));
      fs.mkdirSync(IMAGES_DIR, { recursive: true });
      const fichier = nomFichierUnique(postId, visuel, 'png');
      ecrire(fichier, r.png);
      const canva = nomFichierUnique(postId, `${visuel}-canva`, 'pptx');
      ecrire(canva, r.pptx);
      const photo = { fichier, type: 'image/png', largeur: info.largeur, hauteur: info.hauteur, octets: r.png.length, source: 'mocky' };
      post.photos[visuel] = place >= 0 ? liste.map((f, i) => (i === place ? photo : f)) : [photo, ...liste];
      const precedents = (post.mocky && post.mocky.visuels) || {};
      post.mocky = {
        projet: r.projet,
        lien: r.lienProjet,
        modele: r.modele || '',
        // « inspiration » : le visuel a été fait d'après ces exemples ; Refaire le visuel les reprend.
        ...(r.mode === 'inspiration' ? { mode: 'inspiration', exemples: r.exemples || [] } : {}),
        visuels: { ...precedents, [visuel]: { ecran: r.ecran, lien: r.lien || r.lienProjet, fichier, canva, nomCanva: r.nomCanva, date: new Date().toISOString() } },
      };
      saveDb();
      return post;
    }, { source: 'mocky' });
  } catch (err) {
    ecrits.forEach((f) => supprimerFichierPhoto({ fichier: f }));
    throw err;
  }
}

const mocky = creerMocky({
  dataDir: DATA_DIR,
  HttpError,
  ecrireCode: (demande) => agent.ecrireCode(demande),
  nomStructure,
  lirePost: (id) => {
    const post = db.posts.find((p) => p.id === id);
    if (!post) throw new HttpError(404, t('Post introuvable.'));
    return cloneJson(post);
  },
  // Pour le brief envoyé à Mocky, rédigé en français : la période aussi.
  nomEvenement: (id) => {
    const ev = db.evenements.find((e) => e.id === id);
    return ev ? `${ev.nom} (${avecLangue('fr', () => periodeFr(ev.dateDebut, ev.dateFin || ev.dateDebut))})` : '';
  },
  appliquer: appliquerVisuelMocky,
});

/* Exports envoyés par Mocky, avec une clé d'envoi (envois-mocky.js) */

const ENVOI_DELAI = 2 * 60_000;

/** Un envoi de Mocky, c'est un post puis ses images, en plusieurs requêtes : elles s'annulent d'un coup. */
function groupeEnvoi(id) {
  const e = historique.annuler[historique.annuler.length - 1];
  const suite = e && e.groupe && e.groupe.startsWith(`envoi-${id}-`) && Date.now() - Date.parse(e.date) < ENVOI_DELAI;
  return { source: 'envoi-mocky', groupe: suite ? e.groupe : `envoi-${id}-${crypto.randomBytes(4).toString('hex')}` };
}

const envoisMocky = creerEnvoisMocky({
  dataDir: DATA_DIR,
  HttpError,
  envoyer: (res, status, corps) => send(res, status, corps, SECURITY_HEADERS),
  lireCorps: readBody,
  posts: {
    lister: (query) => filterPosts(query),
    lire: (id) => db.posts.find((p) => p.id === id),
    creer: (champs, marque) => {
      const post = { id: newId('po'), ...cleanPost(champs), envoiMocky: marque };
      return avecHistorique(() => {
        db.posts.push(post);
        saveDb();
        return post;
      }, groupeEnvoi(post.id));
    },
    modifier: (id, champs) => avecHistorique(() => {
      const i = db.posts.findIndex((p) => p.id === id);
      db.posts[i] = cleanPost(champs, db.posts[i]);
      saveDb();
      return db.posts[i];
    }, groupeEnvoi(id)),
    image: (req, id, slot, remplacer) => enregistrerPhoto(req, id, slot, { remplacer, meta: () => groupeEnvoi(id) }),
  },
});

const kosmy = creerKosmyBoard({ dataDir: DATA_DIR, HttpError, jetonDefini: Boolean(TOKEN) });

route('GET', /^\/api\/health$/, () => ({ ok: true }));

/* Historique et agent IA : ces routes ne sont pas elles-mêmes des modifications à mémoriser */
const SANS_HISTORIQUE = { sansHistorique: true };
route('GET', /^\/api\/reglages$/, () => ({ structure: nomStructure() }));
route('PUT', /^\/api\/reglages$/, ({ body }) => modifierReglages(body), SANS_HISTORIQUE);
route('GET', /^\/api\/historique$/, () => etatHistorique());
route('POST', /^\/api\/historique\/annuler$/, () => parcourirHistorique('annuler', 'retablir', 'avant', 'annuler'), SANS_HISTORIQUE);
route('POST', /^\/api\/historique\/retablir$/, () => parcourirHistorique('retablir', 'annuler', 'apres', 'rétablir'), SANS_HISTORIQUE);
route('GET', /^\/api\/agent\/reglages$/, () => agent.publics());
route('PUT', /^\/api\/agent\/reglages$/, ({ body }) => agent.modifier(body), SANS_HISTORIQUE);
route('GET', /^\/api\/agent\/modeles$/, ({ query }) => agent.listerModeles(query.fournisseur));
route('POST', /^\/api\/agent\/tester$/, () => agent.tester(), SANS_HISTORIQUE);
route('POST', /^\/api\/agent\/message$/, ({ body }) => agent.discuter(body), SANS_HISTORIQUE);
route('POST', /^\/api\/agent\/confirmer$/, ({ body }) => agent.confirmer(body), SANS_HISTORIQUE);

route('GET', /^\/api\/mocky\/reglages$/, () => mocky.publics());
route('PUT', /^\/api\/mocky\/reglages$/, ({ body }) => mocky.modifier(body), SANS_HISTORIQUE);
route('POST', /^\/api\/mocky\/tester$/, () => mocky.tester(), SANS_HISTORIQUE);
route('GET', /^\/api\/mocky\/modeles$/, () => mocky.listerModeles());
route('GET', /^\/api\/mocky\/taches$/, () => mocky.listerTaches());
route('GET', /^\/api\/mocky\/taches\/([\w-]+)$/, ({ params }) => mocky.lireTache(params[0]));
// Lance la création, la modification ou la reprise d'un visuel. La tâche enregistre le résultat elle-même, plus tard.
route('POST', /^\/api\/posts\/([\w-]+)\/mocky$/, ({ params, body }) => mocky.lancer(params[0], body), SANS_HISTORIQUE);
route('GET', /^\/api\/posts\/([\w-]+)\/mocky\/modele$/, ({ params }) => {
  const post = db.posts.find((p) => p.id === params[0]);
  if (!post) throw new HttpError(404, t('Post introuvable.'));
  return mocky.modelePour(post);
});
route('GET', /^\/api\/posts\/([\w-]+)\/canva\/(meta|linkedin)$/, ({ params }) => {
  const post = db.posts.find((p) => p.id === params[0]);
  if (!post) throw new HttpError(404, t('Post introuvable.'));
  const v = post.mocky && post.mocky.visuels && post.mocky.visuels[params[1]];
  if (!v || !v.canva) throw new HttpError(404, t('Pas de fichier Canva pour ce visuel.'));
  let raw;
  try {
    raw = fs.readFileSync(cheminPhoto(v.canva));
  } catch {
    throw new HttpError(404, t('Fichier Canva introuvable sur le serveur.'));
  }
  return { raw, type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', filename: v.nomCanva || `${post.datePublication}_${params[1]}_Canva.pptx` };
});

route('GET', /^\/api\/state$/, () => ({
  historique: etatHistorique(),
  structure: nomStructure(),
  evenements: [...db.evenements].sort((a, b) => a.dateDebut.localeCompare(b.dateDebut) || a.nom.localeCompare(b.nom)),
  posts: [...db.posts].sort(byDate),
  statuts: libellesStatuts(),
  plateformes: PLATEFORMES,
}));

/* Événements */
route('GET', /^\/api\/evenements$/, ({ query }) => {
  let list = db.evenements;
  if (query.du) list = list.filter((e) => e.dateFin >= date(query.du, 'du'));
  if (query.au) list = list.filter((e) => e.dateDebut <= date(query.au, 'au'));
  return [...list].sort((a, b) => a.dateDebut.localeCompare(b.dateDebut) || a.nom.localeCompare(b.nom));
});

route('POST', /^\/api\/evenements$/, ({ body }) => {
  const ev = { id: newId('ev'), ...cleanEvent(body) };
  db.evenements.push(ev);
  saveDb();
  return { status: 201, body: ev };
});

route('GET', /^\/api\/evenements\/([\w-]+)$/, ({ params }) => {
  const ev = db.evenements.find((e) => e.id === params[0]);
  if (!ev) throw new HttpError(404, t('Événement introuvable.'));
  return { ...ev, posts: db.posts.filter((p) => p.eventId === ev.id).sort(byDate) };
});

route('PUT', /^\/api\/evenements\/([\w-]+)$/, ({ params, body }) => {
  const i = db.evenements.findIndex((e) => e.id === params[0]);
  if (i < 0) throw new HttpError(404, t('Événement introuvable.'));
  db.evenements[i] = cleanEvent(body, db.evenements[i]);
  saveDb();
  return db.evenements[i];
});

route('DELETE', /^\/api\/evenements\/([\w-]+)$/, ({ params }) => {
  const i = db.evenements.findIndex((e) => e.id === params[0]);
  if (i < 0) throw new HttpError(404, t('Événement introuvable.'));
  const [removed] = db.evenements.splice(i, 1);
  let detaches = 0;
  for (const p of db.posts) {
    if (p.eventId === removed.id) {
      p.eventId = null;
      detaches += 1;
    }
  }
  saveDb();
  return { ok: true, supprime: removed.id, postsDetaches: detaches };
});

/* Posts */
route('GET', /^\/api\/posts$/, ({ query }) => filterPosts(query));

route('POST', /^\/api\/posts$/, ({ body }) => {
  const post = { id: newId('po'), ...cleanPost(body) };
  db.posts.push(post);
  saveDb();
  return { status: 201, body: post };
});

// Changement de statut en lot : { ids: [...], statut: 'valide' } — déclaré avant /:id
route('POST', /^\/api\/posts\/statut$/, ({ body }) => {
  if (!body || !Array.isArray(body.ids) || !body.ids.length) throw new HttpError(400, t('Champ « ids » (liste) attendu.'));
  const nouveau = statut(body.statut);
  const trouves = db.posts.filter((p) => body.ids.includes(p.id));
  const inconnus = body.ids.filter((id) => !trouves.some((p) => p.id === id));
  if (inconnus.length) throw new HttpError(404, t('Posts introuvables : {ids}', { ids: inconnus.join(', ') }));
  if (nouveau === 'planifie') {
    const archives = trouves.filter((p) => p.archive);
    if (archives.length) throw new HttpError(400, messageArchivePlanifie(archives.map((p) => p.titre)));
    const echus = trouves.filter((p) => echeanceAtteinte(p));
    if (echus.length) throw new HttpError(400, messageEcheancePassee(echus.map((p) => p.titre)));
  }
  trouves.forEach((p) => {
    p.statut = nouveau;
  });
  saveDb();
  return { ok: true, modifies: trouves.length, statut: nouveau };
});

// Archives : { ids, theme? } pour ranger (ou changer de thème), { ids, datePublication?, heure? } pour ressortir
route('POST', /^\/api\/posts\/archiver$/, ({ body }) => archiverPosts(body));
route('POST', /^\/api\/posts\/desarchiver$/, ({ body }) => desarchiverPosts(body));
route('GET', /^\/api\/archives\/themes$/, () => themesArchives());

// Fusion de deux posts (ex. un Instagram + un Facebook) : { ids: [a, b], garder?, choix? } — voir fusionnerPosts
route('POST', /^\/api\/posts\/fusionner$/, ({ body }) => fusionnerPosts(body));

// Copies d'un post sur d'autres dates : { dates: ['2026-11-03', ...] }
route('POST', /^\/api\/posts\/([\w-]+)\/cloner$/, ({ params, body }) => clonerPost(params[0], body));

route('GET', /^\/api\/posts\/([\w-]+)$/, ({ params }) => {
  const post = db.posts.find((p) => p.id === params[0]);
  if (!post) throw new HttpError(404, t('Post introuvable.'));
  const ev = post.eventId ? db.evenements.find((e) => e.id === post.eventId) : null;
  return { ...post, evenement: ev || null };
});

route('PUT', /^\/api\/posts\/([\w-]+)$/, ({ params, body }) => {
  const i = db.posts.findIndex((p) => p.id === params[0]);
  if (i < 0) throw new HttpError(404, t('Post introuvable.'));
  db.posts[i] = cleanPost(body, db.posts[i]);
  saveDb();
  return db.posts[i];
});

route('DELETE', /^\/api\/posts\/([\w-]+)$/, ({ params }) => {
  const i = db.posts.findIndex((p) => p.id === params[0]);
  if (i < 0) throw new HttpError(404, t('Post introuvable.'));
  const [removed] = db.posts.splice(i, 1);
  saveDb(); // ses images restent sur le disque tant que l'historique permet d'annuler la suppression
  return { ok: true, supprime: removed.id };
});

/*
 * Images d'un post : visuel « meta » (Instagram + Facebook) ou « linkedin », chacun étant une liste ordonnée (carrousel).
 * L'envoi (POST = ajouter à la fin, PUT = remplacer tout le visuel ; corps = image brute) est traité dans handle().
 *   GET    /posts/:id/photo/:visuel            première image (ancien comportement)
 *   GET    /posts/:id/photo/:visuel/:fichier   une image précise
 *   DELETE /posts/:id/photo/:visuel            retire toutes les images du visuel
 *   DELETE /posts/:id/photo/:visuel/:fichier   retire une image
 *   PUT    /posts/:id/photo/:visuel/ordre      { "fichiers": [...] } nouvel ordre (toutes les images, une fois chacune)
 */
route('GET', /^\/api\/posts\/([\w-]+)\/photo\/(meta|linkedin)(?:\/([\w.-]+))?$/, ({ params }) => {
  const post = db.posts.find((p) => p.id === params[0]);
  if (!post) throw new HttpError(404, t('Post introuvable.'));
  const liste = normaliserPhotos(post.photos)[params[1]];
  const photo = params[2] ? liste.find((f) => f.fichier === params[2]) : liste[0];
  if (!photo) throw new HttpError(404, params[2] ? t('Image introuvable pour ce visuel.') : t('Pas de photo pour ce visuel.'));
  let raw;
  try {
    raw = fs.readFileSync(cheminPhoto(photo.fichier));
  } catch {
    throw new HttpError(404, t('Fichier photo introuvable sur le serveur.'));
  }
  return { raw, type: photo.type, inline: true, cache: 'private, max-age=3600' };
});

route('DELETE', /^\/api\/posts\/([\w-]+)\/photo\/(meta|linkedin)(?:\/([\w.-]+))?$/, ({ params }) => {
  const post = db.posts.find((p) => p.id === params[0]);
  if (!post) throw new HttpError(404, t('Post introuvable.'));
  post.photos = normaliserPhotos(post.photos);
  const slot = params[1];
  const anciennes = post.photos[slot];
  let retirees = anciennes;
  if (params[2]) {
    retirees = anciennes.filter((f) => f.fichier === params[2]);
    if (!retirees.length) throw new HttpError(404, t('Image introuvable pour ce visuel.'));
  }
  post.photos[slot] = anciennes.filter((f) => !retirees.includes(f));
  saveDb();
  return post;
});

route('PUT', /^\/api\/posts\/([\w-]+)\/photo\/(meta|linkedin)\/ordre$/, ({ params, body }) => {
  const post = db.posts.find((p) => p.id === params[0]);
  if (!post) throw new HttpError(404, t('Post introuvable.'));
  post.photos = normaliserPhotos(post.photos);
  const slot = params[1];
  const liste = post.photos[slot];
  const fichiers = body && body.fichiers;
  if (
    !Array.isArray(fichiers) ||
    fichiers.length !== liste.length ||
    new Set(fichiers).size !== fichiers.length ||
    !liste.every((f) => fichiers.includes(f.fichier))
  ) {
    throw new HttpError(400, t('Champ « fichiers » : indique toutes les images du visuel, une seule fois chacune, dans le nouvel ordre.'));
  }
  post.photos[slot] = fichiers.map((nom) => liste.find((f) => f.fichier === nom));
  saveDb();
  return post;
});

/** Le nom de la structure, réduit à ce qu'un nom de fichier accepte partout. */
function suffixeStructure() {
  const propre = nomStructure().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
  return propre ? `_${propre}` : '';
}

/* Export Excel : ?statuts=valide,planifie,publie (défaut) | all  &du=AAAA-MM-JJ &au=AAAA-MM-JJ  &photos=0 (sans les photos) */
route('GET', /^\/api\/export\.xlsx$/, async ({ query }) => {
  const statuts = !query.statuts ? ['valide', 'planifie', 'publie'] : query.statuts === 'all' ? STATUTS : query.statuts.split(',');
  const posts = filterPosts({ statut: statuts.join(','), du: query.du, au: query.au });
  const buffer = await buildWorkbook(posts, { photos: query.photos !== '0' });
  const stamp = new Date().toISOString().slice(0, 10);
  const en = langueCourante() === 'en';
  const periode = query.du || query.au ? `_${query.du || (en ? 'start' : 'debut')}_${query.au || (en ? 'end' : 'fin')}` : '';
  return {
    raw: Buffer.from(buffer),
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `${en ? 'Editorial_calendar' : 'Calendrier_editorial'}${suffixeStructure()}${periode}_${stamp}.xlsx`,
    headers: { 'X-Calendy-Posts': String(posts.length) },
  };
});

/* ------------------------------------------------------------------ */
/* HTTP                                                               */
/* ------------------------------------------------------------------ */

function jetonRecu(req) {
  const header = req.headers.authorization || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : req.headers['x-calendy-token'] || '';
  return nettoyerJeton(given);
}

function jetonEgal(donne, attendu) {
  const a = crypto.createHash('sha256').update(String(donne)).digest();
  const b = crypto.createHash('sha256').update(attendu).digest();
  return crypto.timingSafeEqual(a, b);
}

function tokenOk(req) {
  if (!TOKEN) return true;
  const ok = jetonEgal(jetonRecu(req), TOKEN);
  // Aide au diagnostic : on journalise la longueur (jamais la valeur) d'un jeton refusé.
  if (!ok) {
    const recu = jetonRecu(req);
    if (recu) console.warn(`Jeton refusé : ${recu.length} caractères reçus, ${TOKEN.length} attendus.`);
  }
  return ok;
}

function readBody(req) {
  // Les événements du flux ne s'exécutent pas dans la langue de la requête : les messages se préparent ici.
  const tropGros = t('Requête trop volumineuse.');
  const illisible = t('JSON invalide.');
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, tropGros));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, illisible));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

/* ------------------------------------------------------------------ */
/* Connexion avec Kosmy Board                                         */
/* ------------------------------------------------------------------ */

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Adresse publique de Calendy : CALENDY_PUBLIC_URL, sinon déduite de la requête (derrière un proxy, X-Forwarded-Proto). */
function adressePublique(req) {
  const fixee = (process.env.CALENDY_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (fixee) return fixee;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return `${proto === 'https' ? 'https' : 'http'}://${req.headers.host || `localhost:${PORT}`}`;
}

/** Petite page HTML (erreur de connexion), au style de Calendy. */
function pageKosmy(res, status, titre, message, { lien = '/', libelle = t('Retour à Calendy'), cookies = [] } = {}) {
  const html = Buffer.from(`<!doctype html><html lang="${langueCourante()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(titre)} · Calendy</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font:17px/1.55 "Atkinson Hyperlegible","Segoe UI",system-ui,sans-serif;color:#1B2A41;background:radial-gradient(900px 440px at 88% -60px,#D5E4FB 0,transparent 72%) no-repeat,radial-gradient(760px 400px at 6% -60px,#FFE7BF 0,transparent 72%) no-repeat,#F8F5EF}
main{max-width:520px;background:#fff;border-radius:20px;padding:28px;box-shadow:0 4px 10px rgba(27,42,65,.07),0 12px 32px rgba(27,42,65,.1)}
h1{margin:0 0 10px;font-size:23px;color:#2353B0}
p{margin:0 0 18px}
a{display:inline-flex;padding:9px 16px;border-radius:10px;background:linear-gradient(180deg,#2C62C6,#2353B0);color:#fff;font-weight:700;text-decoration:none}
</style></head><body><main><h1>${escHtml(titre)}</h1><p>${escHtml(message)}</p><a href="${escHtml(lien)}">${escHtml(libelle)}</a></main></body></html>`);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': html.length,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    ...(cookies.length ? { 'Set-Cookie': cookies } : {}),
  });
  res.end(html);
}

function redirection(res, vers, cookies = []) {
  res.writeHead(303, { ...SECURITY_HEADERS, Location: vers, 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  res.end();
}

/** GET /auth/kosmy-board/login (bouton de Calendy, ou « Ouvrir » du Board avec iss et target_link_uri) et /callback. */
async function parcoursKosmy(req, res, pathname, query) {
  const base = adressePublique(req);
  try {
    if (pathname === LOGIN_PATH) {
      const { url, cookie } = await kosmy.demarrer({ base, iss: query.iss, cible: query.target_link_uri, mode: 'connexion' });
      return redirection(res, url, [cookie]);
    }
    const r = await kosmy.terminer({ base, query, req });
    return redirection(res, r.mode === 'relier' ? '/?kosmy=relie' : r.cible, r.cookies);
  } catch (err) {
    if (!(err instanceof OidcErreur)) throw err;
    if (err.code === 'non_relie') {
      return pageKosmy(res, 403, t('Compte non relié'), `${err.message} ${t('Ouvre Calendy avec le jeton d’accès, puis Réglages → Kosmy Board → « Relier à Kosmy Board ».')}`, { libelle: t('Se connecter avec le jeton') });
    }
    // Compte désactivé depuis le Board, ou accès donné par le Board impossible à appliquer : la raison, telle quelle.
    if (err.code === 'desactive' || err.code === 'acces') return pageKosmy(res, 403, t('Accès refusé'), err.message);
    if (!['state', 'refuse', 'inactif'].includes(err.code)) console.warn(`Connexion Kosmy Board refusée (${err.code}) : ${err.message}`);
    return pageKosmy(res, err.code === 'refuse' ? 403 : 400, t('Connexion impossible'), err.message);
  }
}

/*
 * Admin dans Kosmy Board (kosmy-board-admin.js) : le serveur du Board décrit et pilote les réglages de Calendy avec un
 * jeton à usage unique. Ces routes passent avant le contrôle d'Origin, le jeton CALENDY_TOKEN et la session par cookie :
 * elles ont leur propre authentification et répondent toujours en JSON, sans CORS ni redirection.
 */
const adminBoard = creerAdminBoard({
  kosmy,
  OidcErreur,
  HttpError,
  envoyer: (res, status, corps) => send(res, status, corps, SECURITY_HEADERS),
  lireCorps: readBody,
  adressePublique,
  calendy: {
    version: VERSION,
    fuseau: FUSEAU,
    historiqueMax: HISTORIQUE_MAX,
    agent,
    mocky,
    donnees: () => ({ posts: db.posts, evenements: db.evenements }),
    nombreImages: (post) => toutesLesPhotos(post.photos).length,
    aujourdhui: () => instantLocal().jour,
    publierPostsEchus,
    etatHistorique,
    nomStructure,
    modifierReglages,
    jetonValide: (valeur) => Boolean(TOKEN) && jetonEgal(nettoyerJeton(valeur), TOKEN),
  },
});

/*
 * Utilisateurs gérés par Kosmy Board (kosmy-board-users.js, protocole kosmy.board-users.v1) : le Board admet, met à jour
 * ou désactive les comptes de la liste d'accès, avec le même jeton que l'admin dans le Board. Mêmes règles de passage.
 */
const usersBoard = creerUtilisateursBoard({
  kosmy,
  OidcErreur,
  HttpError,
  envoyer: (res, status, corps) => send(res, status, corps, SECURITY_HEADERS),
  lireCorps: readBody,
});

/** Routes /api/kosmy-board/* et /api/session (hors de portée de l'agent IA) ; renvoie true si la requête a été traitée. */
async function apiKosmy(req, res, pathname, acces) {
  if (!pathname.startsWith('/api/kosmy-board/') && pathname !== '/api/session') return false;
  const base = adressePublique(req);
  if (req.method === 'GET' && pathname === '/api/session') {
    send(res, 200, { acces: acces.type, compte: acces.compte || null, kosmyBoard: kosmy.actif() }, SECURITY_HEADERS);
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/kosmy-board/deconnexion') {
    send(res, 200, { ok: true }, { ...SECURITY_HEADERS, 'Set-Cookie': kosmy.cookieDeconnexion(base) });
    return true;
  }
  // Le reste règle la connexion unique : réservé au jeton, jamais à une session ouverte par le Board.
  if (acces.type !== 'jeton') {
    throw new HttpError(403, acces.type === 'ouvert' ? t('Définis d’abord CALENDY_TOKEN sur le serveur.') : t('Réservé à une connexion avec le jeton d’accès de Calendy.'));
  }
  const corps = async () => {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, t('Content-Type application/json requis.'));
    return readBody(req);
  };
  if (req.method === 'GET' && pathname === '/api/kosmy-board/reglages') {
    send(res, 200, kosmy.publics(base), SECURITY_HEADERS);
    return true;
  }
  if (req.method === 'PUT' && pathname === '/api/kosmy-board/reglages') {
    send(res, 200, kosmy.modifier(await corps(), base), SECURITY_HEADERS);
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/kosmy-board/relier') {
    await corps();
    try {
      const { url, cookie } = await kosmy.demarrer({ base, cible: '/', mode: 'relier' });
      send(res, 200, { url }, { ...SECURITY_HEADERS, 'Set-Cookie': cookie });
    } catch (err) {
      if (err instanceof OidcErreur) throw new HttpError(err.code === 'inactif' ? 409 : 424, err.message);
      throw err;
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/kosmy-board/retirer') {
    const body = await corps();
    // Retirer un compte de la liste demande de ressaisir le jeton, comme un mot de passe.
    if (!jetonEgal(nettoyerJeton(body.jeton), TOKEN)) throw new HttpError(403, t('Jeton d’accès incorrect : le compte n’a pas été retiré.'));
    send(res, 200, kosmy.retirer(String(body.sub || ''), base), SECURITY_HEADERS);
    return true;
  }
  throw new HttpError(404, t('Route inconnue.'));
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const query = Object.fromEntries(url.searchParams);

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const html = fs.readFileSync(INDEX_FILE);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Cache-Control': 'no-cache',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; connect-src 'self'; frame-ancestors 'none'",
    });
    return res.end(html);
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'GET' && (pathname === LOGIN_PATH || pathname === CALLBACK_PATH)) return parcoursKosmy(req, res, pathname, query);
  // Le Board choisit la langue par Accept-Language, à sa façon (langueDe) : les messages de Calendy qu'il relaie suivent la même.
  if (adminBoard.concerne(pathname)) return avecLangue(langueDe(req.headers['accept-language']), () => adminBoard.traiter(req, res, pathname));
  if (usersBoard.concerne(pathname)) return avecLangue(langueDe(req.headers['accept-language']), () => usersBoard.traiter(req, res, pathname));

  if (!pathname.startsWith('/api/')) return send(res, 404, { error: t('Introuvable.') }, SECURITY_HEADERS);

  // Anti-CSRF : un navigateur qui appelle l'API depuis un autre site envoie un en-tête Origin différent de l'hôte.
  // Le pont MCP et curl n'envoient pas d'Origin ; l'interface, elle, appelle son propre hôte.
  if (req.headers.origin) {
    let origineHote = '';
    try { origineHote = new URL(req.headers.origin).host; } catch { /* origine illisible : refusée plus bas */ }
    if (origineHote !== req.headers.host) return send(res, 403, { error: t('Origine non autorisée.') }, SECURITY_HEADERS);
  }

  // Ce que la page de connexion a besoin de savoir sans être connectée : la connexion par le Board est-elle proposée ?
  if (req.method === 'GET' && pathname === '/api/kosmy-board/etat') return send(res, 200, { actif: kosmy.actif() }, SECURITY_HEADERS);

  // Une clé d'envoi Mocky (Réglages → Mocky) n'ouvre que le dépôt de posts à valider, même si Calendy n'a pas de jeton.
  const cleEnvoi = envoisMocky.reconnaitre(jetonRecu(req));
  if (cleEnvoi) {
    publierPostsEchus();
    return envoisMocky.traiter(req, res, pathname, query, cleEnvoi);
  }

  // Accès : le jeton (accès complet), sinon une session ouverte par Kosmy Board (le calendrier, pas les réglages de connexion).
  let acces = { type: TOKEN ? 'jeton' : 'ouvert' };
  if (pathname !== '/api/health' && !tokenOk(req)) {
    const compte = kosmy.session(req);
    if (!compte) return send(res, 401, { error: t('Jeton d’accès manquant ou invalide.') }, SECURITY_HEADERS);
    acces = { type: 'kosmy', compte };
  }

  if (await apiKosmy(req, res, pathname, acces)) return;
  if (await envoisMocky.reglages(req, res, pathname, acces)) return;

  // Restrictions d'un compte Kosmy Board (choisies par un administrateur du Board) : lecture seule, agent IA.
  if (acces.type === 'kosmy') {
    const refus = refusRestrictions(req.method, pathname, acces.compte.restrictions);
    if (refus) return send(res, 403, { error: refus }, SECURITY_HEADERS);
  }

  // Les posts « Planifié » arrivés à échéance passent en « Publié » avant toute lecture ou écriture : on ne voit jamais un état périmé.
  if (pathname !== '/api/health') publierPostsEchus();

  // Envoi d'une image : le corps est l'image elle-même (pas du JSON). POST l'ajoute au carrousel, PUT remplace tout le visuel.
  const mPhoto = (req.method === 'PUT' || req.method === 'POST') && pathname.match(/^\/api\/posts\/([\w-]+)\/photo\/(meta|linkedin)$/);
  if (mPhoto) {
    const remplacer = req.method === 'PUT';
    return send(res, remplacer ? 200 : 201, await enregistrerPhoto(req, mPhoto[1], mPhoto[2], { remplacer }), SECURITY_HEADERS);
  }

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const match = pathname.match(r.pattern);
    if (!match) continue;
    const hasBody = req.method === 'POST' || req.method === 'PUT';
    if (hasBody && !/^application\/json/i.test(req.headers['content-type'] || '')) {
      throw new HttpError(415, t('Content-Type application/json requis.'));
    }
    const body = hasBody ? await readBody(req) : undefined;
    const executer = () => r.handler({ params: match.slice(1), query, body });
    const result = await (req.method === 'GET' || r.sansHistorique ? executer() : avecHistorique(executer));
    if (result && result.raw && result.inline) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': result.type,
        'Content-Length': result.raw.length,
        'Cache-Control': result.cache || 'no-store',
      });
      return res.end(result.raw);
    }
    if (result && result.raw) {
      const name = encodeURIComponent(result.filename);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        ...result.headers,
        'Content-Type': result.type,
        'Content-Length': result.raw.length,
        'Content-Disposition': `attachment; filename="${result.filename.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${name}`,
        'Access-Control-Expose-Headers': 'Content-Disposition, X-Calendy-Posts',
        'Cache-Control': 'no-store',
      });
      return res.end(result.raw);
    }
    if (result && result.status && result.body !== undefined) return send(res, result.status, result.body, SECURITY_HEADERS);
    return send(res, 200, result, SECURITY_HEADERS);
  }
  return send(res, 404, { error: t('Route inconnue.') }, SECURITY_HEADERS);
}

// Chaque requête s'exécute dans sa langue (X-Calendy-Lang, sinon Accept-Language, sinon français) : t() la retrouve
// partout, y compris dans le travail qui continue après la réponse (tâches Mocky).
const server = http.createServer((req, res) => {
  avecLangue(langueRequete(req), () => handle(req, res).catch((err) => {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message }, SECURITY_HEADERS);
    console.error(err);
    return send(res, 500, { error: t('Erreur interne du serveur.') }, SECURITY_HEADERS);
  }));
});

if (require.main === module) {
  loadDb();
  chargerHistorique();
  publierPostsEchus();
  // Même sans visite, le fichier de données est tenu à jour : on vérifie les échéances chaque minute.
  setInterval(() => publierPostsEchus(), 60_000).unref();
  server.listen(PORT, HOST, () => {
    console.log(`Calendy prêt sur http://${HOST}:${PORT}  (données : ${DATA_FILE})`);
    if (!TOKEN) {
      console.log('Aucun CALENDY_TOKEN défini : l’API est ouverte à quiconque atteint ce port.');
    } else {
      const retouche = TOKEN !== TOKEN_BRUT ? ' (espaces ou guillemets en trop retirés)' : '';
      console.log(`Jeton d'accès actif : ${TOKEN.length} caractères${retouche}.`);
    }
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { semaineLabel, periodeFr, nettoyerJeton, echeanceAtteinte };
