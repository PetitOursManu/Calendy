'use strict';
/**
 * Langue des textes que le serveur de Calendy renvoie : français (par défaut) ou anglais.
 *
 * À la façon de gettext, le texte français EST la clé : t('Post introuvable.') rend ce texte tel quel en français,
 * et sa traduction (i18n-en.js) en anglais. Une clé sans traduction retombe sur le texte français.
 *
 *   t('Événement introuvable : {id}', { id })                     {nom} est remplacé par la valeur donnée
 *   tn(n, '{n} post ressorti des archives', '{n} posts ressortis des archives')
 *                                                                 pluriel : en français dès que n > 1 ; en anglais,
 *                                                                 dès que n ≠ 1 (la traduction est une paire [un, plusieurs])
 *   guillemets(titre)                                             « titre » en français, “titre” en anglais
 *
 * Les textes qu'on montre à la personne passent par t() ; ceux que seul un modèle d'IA lit (consignes, résultats
 * d'outils) restent en français.
 *
 * La langue d'une requête vit dans un AsyncLocalStorage : le point d'entrée HTTP la choisit (langueRequete) et exécute
 * la requête dans avecLangue(…). t() marche alors partout sans passer la langue de fonction en fonction, y compris dans
 * le travail qui continue après la réponse : une tâche Mocky garde la langue de la personne qui l'a lancée.
 * Hors de toute requête (démarrage, vérification des échéances chaque minute) : français.
 *
 * Attention aux événements d'un flux (req.on('data'), req.on('end')…) : ils ne s'exécutent pas dans le contexte de la
 * requête. Un message qui doit y servir se prépare avant, là où la langue est connue (voir readBody dans server.js).
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const EN = require('./i18n-en.js');

const LANGUES = ['fr', 'en'];
const LANGUE_DEFAUT = 'fr';
const TRADUCTIONS = { en: EN };

const langue = new AsyncLocalStorage();
const has = (objet, cle) => Object.prototype.hasOwnProperty.call(objet, cle);

/** La langue de la requête en cours ; français hors de toute requête. */
const langueCourante = () => langue.getStore() || LANGUE_DEFAUT;

/** Exécute `fn` (et tout le travail asynchrone qu'elle lance) dans la langue donnée. */
const avecLangue = (code, fn) => langue.run(LANGUES.includes(code) ? code : LANGUE_DEFAUT, fn);

/**
 * La langue préférée d'un en-tête Accept-Language : anglais si la première langue demandée (la mieux notée) est
 * l'anglais, français sinon. « * » (ce qu'envoie fetch dans Node) ou un en-tête absent : français.
 */
function langueAcceptee(entete) {
  let meilleure = null;
  for (const morceau of String(entete || '').split(',')) {
    const [tag, ...params] = morceau.trim().split(';');
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)).find(Boolean);
    const poids = q ? Number(q[1]) : 1;
    if (!tag.trim() || !(poids > 0)) continue;
    if (!meilleure || poids > meilleure.poids) meilleure = { tag: tag.trim().toLowerCase(), poids };
  }
  return meilleure && /^en(-|$)/.test(meilleure.tag) ? 'en' : LANGUE_DEFAUT;
}

/**
 * La langue d'une requête HTTP : l'en-tête X-Calendy-Lang de l'interface (fr ou en) s'il est valide, sinon
 * Accept-Language (les pages ouvertes par le navigateur, comme la connexion Kosmy Board), sinon français.
 */
function langueRequete(req) {
  const entetes = (req && req.headers) || {};
  const voulue = String(entetes['x-calendy-lang'] || '').trim().toLowerCase().split('-')[0];
  if (LANGUES.includes(voulue)) return voulue;
  return langueAcceptee(entetes['accept-language']);
}

/** Remplace {nom} par vars.nom. Un {nom} sans valeur donnée reste tel quel. */
function remplir(texte, vars) {
  if (!vars) return texte;
  return texte.replace(/\{(\w+)\}/g, (tout, cle) => (has(vars, cle) ? String(vars[cle]) : tout));
}

const traduction = (cle) => {
  const dico = TRADUCTIONS[langueCourante()];
  return dico && has(dico, cle) ? dico[cle] : undefined;
};

/** Le texte français `fr`, ou sa traduction dans la langue de la requête. */
function t(fr, vars) {
  const trad = traduction(fr);
  return remplir(typeof trad === 'string' ? trad : fr, vars);
}

/**
 * Singulier ou pluriel selon `n`. La traduction, rangée sous le singulier français, est une paire [un, plusieurs].
 * {n} est rempli tout seul.
 */
function tn(n, un, plusieurs, vars) {
  const trad = traduction(un);
  const texte = Array.isArray(trad) ? trad[n !== 1 ? 1 : 0] : n > 1 ? plusieurs : un;
  return remplir(texte, { n, ...vars });
}

/** Un texte cité : « x » en français, “x” en anglais. */
const guillemets = (texte) => (langueCourante() === 'en' ? `“${texte}”` : `« ${texte} »`);

/** Un nombre avec ses séparateurs de milliers : 3 000 en français, 3,000 en anglais. */
const nombre = (n) => Number(n).toLocaleString(langueCourante() === 'en' ? 'en-GB' : 'fr-FR');

const CALENDRIERS = {
  fr: {
    mois: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
    moisCourts: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'],
    jours: ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'],
  },
  en: {
    mois: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    moisCourts: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    jours: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  },
};

/** Les noms des mois et des jours (dimanche en premier) dans la langue de la requête. */
const calendrier = () => CALENDRIERS[langueCourante()] || CALENDRIERS.fr;

/** Le jour du mois tel qu'on l'écrit dans une date : « 1er » en français pour le premier, « 1 » en anglais. */
const jourDuMois = (j) => (j === 1 ? t('1er') : String(j));

/** Une date AAAA-MM-JJ en toutes lettres : « 3 octobre 2026 », « 1er novembre 2026 » ; en anglais « 3 October 2026 ». */
function dateLongue(iso) {
  const [annee, mois, jour] = String(iso).split('-').map(Number);
  return `${jourDuMois(jour)} ${calendrier().mois[mois - 1]} ${annee}`;
}

module.exports = { LANGUES, EN, langue, langueCourante, avecLangue, langueAcceptee, langueRequete, t, tn, guillemets, nombre, calendrier, jourDuMois, dateLongue };
