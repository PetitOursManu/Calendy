'use strict';
/**
 * Exports envoyés par Mocky (« Envoyer vers une application » → Calendy, et le calendrier d'une campagne).
 *
 * Le serveur de Mocky appelle l'API de Calendy avec une adresse et un jeton. Plutôt que de lui confier CALENDY_TOKEN,
 * qui ouvre tout, on lui crée ici une clé d'envoi : elle dépose des idées à valider et leurs images, retrouve ce qu'un
 * Mocky a déjà envoyé, et rien d'autre. Elle ne lit pas le reste du calendrier, ne valide pas, ne supprime pas.
 *
 * Les clés sont dans DATA_DIR/envois-mocky.json, sous forme d'empreinte : la clé elle-même n'est montrée qu'à sa création.
 * Un post envoyé porte `envoiMocky: { nom, date }`, c'est à cela qu'on le reconnaît.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { t } = require('./i18n.js');

const PREFIXE = 'calendy_mk_';
const CLES_MAX = 10;
const NOM_MAX = 60;
/** Ce que Mocky peut dire d'un nouveau post. Le statut n'en fait pas partie : c'est toujours une idée à valider. */
const CHAMPS_CREATION = ['titre', 'datePublication', 'heure', 'plateformes', 'imageIdee', 'description', 'hashtags'];
/** Ensuite, seuls le jour et l'heure suivent Mocky : le texte est celui de Calendy. */
const CHAMPS_MISE_A_JOUR = ['datePublication', 'heure'];

const garder = (objet, champs) =>
  Object.fromEntries(champs.filter((c) => objet && Object.prototype.hasOwnProperty.call(objet, c)).map((c) => [c, objet[c]]));
const empreinte = (cle) => crypto.createHash('sha256').update(String(cle)).digest('hex');

/**
 * `posts` donne accès au calendrier : lister(query), lire(id), creer(champs, marque), modifier(id, champs) et
 * image(req, id, visuel, remplacer). Les écritures passent par l'historique (Annuler).
 */
function creerEnvoisMocky({ dataDir, HttpError, envoyer, lireCorps, posts }) {
  const FICHIER = path.join(dataDir, 'envois-mocky.json');
  let cles = null;

  function charger() {
    if (cles) return cles;
    let texte;
    try {
      texte = fs.readFileSync(FICHIER, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      cles = [];
      return cles;
    }
    try {
      const lu = JSON.parse(texte);
      cles = Array.isArray(lu.cles) ? lu.cles.filter((c) => c && typeof c.id === 'string' && /^[0-9a-f]{64}$/.test(c.empreinte)) : [];
    } catch {
      console.error(`${FICHIER} est illisible : aucune clé d’envoi Mocky n’est acceptée.`);
      cles = [];
    }
    return cles;
  }

  function enregistrer(liste) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${FICHIER}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ cles: liste }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, FICHIER);
    cles = liste;
  }

  const publique = ({ id, nom, creeLe, dernierEnvoi, envois }) => ({ id, nom, creeLe, dernierEnvoi: dernierEnvoi || null, envois: envois || 0 });

  /** Ce que l'interface peut savoir : jamais une clé ni son empreinte. `adresse` : celle à donner à Mocky, si elle est fixée. */
  const publics = () => ({ cles: charger().map(publique), max: CLES_MAX, adresse: (process.env.CALENDY_PUBLIC_URL || '').trim().replace(/\/+$/, '') });

  function creer(body) {
    const nom = typeof (body && body.nom) === 'string' ? body.nom.replace(/\s+/g, ' ').trim() : '';
    if (!nom) throw new HttpError(400, t('Donne un nom à ce Mocky, pour le reconnaître.'));
    if (nom.length > NOM_MAX) throw new HttpError(400, t('Le nom dépasse {n} caractères.', { n: NOM_MAX }));
    const liste = charger();
    if (liste.length >= CLES_MAX) throw new HttpError(400, t('Maximum {n} clés : retire celles qui ne servent plus.', { n: CLES_MAX }));
    const cle = PREFIXE + crypto.randomBytes(32).toString('base64url');
    const entree = { id: `mk-${crypto.randomBytes(4).toString('hex')}`, nom, empreinte: empreinte(cle), creeLe: new Date().toISOString(), envois: 0 };
    enregistrer([...liste, entree]);
    return { ...publics(), cle };
  }

  function retirer(id) {
    const liste = charger();
    if (!liste.some((c) => c.id === id)) throw new HttpError(404, t('Clé introuvable.'));
    enregistrer(liste.filter((c) => c.id !== id));
    return publics();
  }

  /** La clé d'envoi que porte une requête, ou null. */
  function reconnaitre(jeton) {
    if (typeof jeton !== 'string' || !jeton.startsWith(PREFIXE)) return null;
    const recu = Buffer.from(empreinte(jeton), 'hex');
    return charger().find((c) => crypto.timingSafeEqual(recu, Buffer.from(c.empreinte, 'hex'))) || null;
  }

  function noterEnvoi(id) {
    try {
      enregistrer(charger().map((c) => (c.id === id ? { ...c, envois: (c.envois || 0) + 1, dernierEnvoi: new Date().toISOString() } : c)));
    } catch (err) {
      console.error('Dernier envoi de Mocky non noté :', err.message); // le post, lui, est bien arrivé
    }
  }

  /** Un post tel que Mocky a besoin de le voir pour le retrouver : rien de ce qui est écrit dans Calendy. */
  const vue = ({ id, titre, datePublication, heure, plateformes, statut }) => ({ id, titre, datePublication, heure, plateformes, statut });

  function deMocky(id) {
    const post = posts.lire(id);
    if (!post || !post.envoiMocky) throw new HttpError(404, t('Post introuvable.'));
    return post;
  }

  async function corpsJson(req) {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, t('Content-Type application/json requis.'));
    const body = await lireCorps(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, t('Corps JSON attendu.'));
    return body;
  }

  /** Une requête faite avec une clé d'envoi : seules ces routes existent pour elle. */
  async function traiter(req, res, pathname, query, cle) {
    const photo = pathname.match(/^\/api\/posts\/([\w-]+)\/photo\/(meta|linkedin)$/);
    if (photo && (req.method === 'POST' || req.method === 'PUT')) {
      deMocky(photo[1]);
      const remplacer = req.method === 'PUT';
      return envoyer(res, remplacer ? 200 : 201, vue(await posts.image(req, photo[1], photo[2], remplacer)));
    }
    if (pathname === '/api/posts' && req.method === 'GET') {
      return envoyer(res, 200, posts.lister(query).filter((p) => p.envoiMocky).map(vue));
    }
    if (pathname === '/api/posts' && req.method === 'POST') {
      const champs = garder(await corpsJson(req), CHAMPS_CREATION);
      const post = posts.creer(champs, { nom: cle.nom, date: new Date().toISOString() });
      noterEnvoi(cle.id);
      return envoyer(res, 201, vue(post));
    }
    const un = pathname.match(/^\/api\/posts\/([\w-]+)$/);
    if (un && req.method === 'GET') return envoyer(res, 200, vue(deMocky(un[1])));
    if (un && req.method === 'PUT') {
      const champs = garder(await corpsJson(req), CHAMPS_MISE_A_JOUR);
      deMocky(un[1]);
      const post = posts.modifier(un[1], champs);
      noterEnvoi(cle.id);
      return envoyer(res, 200, vue(post));
    }
    throw new HttpError(403, t('Cette clé sert seulement à envoyer des posts depuis Mocky.'));
  }

  /** Les réglages (/api/mocky/envois) : renvoie true si la requête a été traitée. */
  async function reglages(req, res, pathname, acces) {
    const m = pathname.match(/^\/api\/mocky\/envois(?:\/([\w-]+))?$/);
    if (!m) return false;
    // Une clé survit au compte qui l'a créée : seul le jeton d'accès (ou un Calendy sans jeton) peut en faire.
    if (acces.type === 'kosmy') throw new HttpError(403, t('Réservé à une connexion avec le jeton d’accès de Calendy.'));
    if (!m[1] && req.method === 'GET') envoyer(res, 200, publics());
    else if (!m[1] && req.method === 'POST') envoyer(res, 201, creer(await corpsJson(req)));
    else if (m[1] && req.method === 'DELETE') envoyer(res, 200, retirer(m[1]));
    else throw new HttpError(404, t('Route inconnue.'));
    return true;
  }

  return { publics, creer, retirer, reconnaitre, traiter, reglages };
}

module.exports = { creerEnvoisMocky, PREFIXE, CLES_MAX };
