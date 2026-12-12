'use strict';
/**
 * Visuels Mocky : Calendy demande à Mocky (son serveur MCP, avec une clé d'assistant) le visuel d'un post,
 * puis range le PNG dans les images du post et le fichier Canva (.pptx, « tout en éléments séparés ») à côté.
 *
 * - Un projet Mocky par post : le premier visuel crée le projet, à partir du modèle choisi (create_design avec
 *   template_id) ; le second visuel du même post (l'autre réseau) est ajouté dans ce même projet (add_screen).
 * - Le modèle se choisit par événement, puis par thème (l'atelier du post), puis le modèle par défaut.
 * - Une modification demandée passe par edit_design (Mocky garde la version précédente) ; « Mettre à jour l'image du post »
 *   ré-exporte simplement l'écran, pour récupérer une retouche faite à la main dans Mocky.
 *
 * Une génération prend de 30 secondes à plusieurs minutes : chaque demande devient une « tâche » suivie par
 * l'interface (GET /api/mocky/taches). Mocky ne fait qu'un design à la fois par compte : Calendy aussi.
 *
 * Réglages dans DATA_DIR/mocky.json (fichier séparé de data.json, mode 600). MOCKY_URL et MOCKY_API_KEY,
 * si elles existent, ont la priorité sur ce qui est saisi dans l'interface. La clé n'est jamais renvoyée au navigateur.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { t, tn, guillemets, nombre } = require('./i18n.js');

const VISUELS = {
  meta: { libelle: 'Instagram et Facebook', ecran: 'instagram', court: 'Insta-Facebook' },
  linkedin: { libelle: 'LinkedIn', ecran: 'linkedin', court: 'LinkedIn' },
};
const ATTENTE_MAX = 20 * 60 * 1000; // une génération avec Muse peut être longue ; au-delà, on abandonne
const TELECHARGEMENT_MAX = 40 * 1024 * 1024;
const TACHES_GARDEES = 30;
const MODELE_RE = /^[A-Za-z0-9_-]{1,64}$/;
/**
 * Délais côté Calendy. Sans eux, un Mocky injoignable laissait la requête du navigateur ouverte jusqu'à ce que le
 * proxy placé devant Calendy coupe et renvoie SA page d'erreur HTML : l'interface affichait alors
 * « Unexpected token '<' » au lieu de la vraie raison. Ils restent bien en dessous des délais habituels d'un proxy (60 s).
 */
const DELAI_CONNEXION = 15000;
const DELAI_LECTURE = 20000;
const DELAI_TRAVAIL = 120000;
/**
 * Le code des erreurs venues de Mocky : 424 (« dépendance en échec »), jamais 502 ni 504. Un proxy placé devant
 * Calendy (Traefik, Cloudflare…) remplace une réponse 502 ou 504 par SA page d'erreur HTML, et le message qui
 * expliquait le problème n'arrivait jamais à l'écran.
 */
const ERREUR_SERVICE = 424;

/** Pour comparer deux thèmes sans tenir compte des majuscules, des accents ni des espaces. */
const cleTheme = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Les formats d'image que Mocky sait faire pour un post (son `page_format`). Vide : celui du type d'écran. */
const FORMATS = {
  'social-square': 'Carré 1:1 (1080 × 1080)',
  'social-portrait': 'Portrait 4:5 (1080 × 1350)',
  'social-story': 'Story 9:16 (1080 × 1920)',
  'social-landscape': 'Paysage 1,91:1 (1200 × 628)',
};
const REDACTEURS = ['mocky', 'calendy'];
const CONSIGNES_MAX = 3000;
const EXEMPLES_MAX = 4;

/**
 * Quand Calendy écrit lui-même le code (réglage « L'agent IA de Calendy ») : la consigne qui fait de lui un copiste
 * du modèle, comme le fait Claude Desktop avec la compétence Elisa30. Les règles de Mocky contiennent alors le code
 * complet du modèle (LAYOUT MODEL) ; le recopier en ne changeant que le contenu est ce qui garde le visuel fidèle.
 */
const CONSIGNE_COPIE = `Tu écris pour Calendy le composant d'un visuel de réseau social, en suivant les règles de Mocky ci-dessus.
Si ces règles contiennent un LAYOUT MODEL (le code d'un modèle choisi par l'utilisateur), PARS DE CE CODE : recopie-le et ne change que le contenu propre à ce post (titres, accroche, liste, textes, photo). Garde à l'identique la structure, les classes, les couleurs, les polices, les tailles et les blocs fixes (coordonnées, contact, emplacement du logo). Vérifie qu'aucun texte de l'ancien sujet ne reste.
Le nouveau texte doit tenir dans la place de l'ancien :
- garde les mêmes largeurs et hauteurs de blocs, de pastilles et de cadres (ne passe pas d'une largeur fixe à une largeur automatique, ni l'inverse) ;
- un libellé court (pastille, bouton, étiquette) tient sur UNE ligne : s'il est plus long que celui du modèle, raccourcis-le plutôt que de le laisser passer à la ligne ;
- les éléments décoratifs liés à un texte (soulignement, filet, surlignage, trait sous un titre) restent à la même place par rapport à ce texte : s'ils ont une position fixe calée sur l'ancien texte, recale-les sur le nouveau ;
- les icônes restent du même jeu et du même style que celles du modèle ; une icône qui change de sens prend une icône de ce même jeu ;
- la photo : si les règles donnent l'adresse d'une photo pour ce post, elle REMPLACE celle du modèle, au même endroit et dans la même forme (arche, cadre…). Ne dessine pas d'illustration à la place d'une photo.
Si ces règles contiennent des STYLE EXAMPLES (plusieurs posts donnés en exemple) au lieu d'un LAYOUT MODEL, ne recopie aucun d'eux : compose un visuel de la même famille (identité, couleurs, polices, types de blocs, traitement de la photo), avec une mise en page adaptée à ce post, et garde tels quels les éléments que tous les exemples partagent (coordonnées, emplacement du logo).
Réponds uniquement par le composant complet, sans explication.`;

/** Les deux parties de ce que Mocky donne à écrire (submit_screen) : ses règles et la demande. */
function decouperContrat(texte) {
  const t = String(texte || '');
  const regles = t.search(/^## (RÈGLES|RULES)\b.*$/m);
  const demande = Math.max(t.lastIndexOf('\n## DEMANDE'), t.lastIndexOf('\n## REQUEST'));
  if (regles < 0 || demande < regles) return null;
  const finTitre = t.indexOf('\n', regles);
  const debutDemande = t.indexOf('\n', demande + 1);
  return { regles: t.slice(finTitre + 1, demande).trim(), demande: t.slice(debutDemande + 1).trim() };
}

function creerMocky({ dataDir, HttpError, lirePost, nomEvenement, appliquer, nomStructure, ecrireCode = null, client: clientInjecte }) {
  const FICHIER = path.join(dataDir, 'mocky.json');
  const taches = new Map();
  let modelesCache = null;

  /* ------------------------------ réglages ------------------------------ */

  const defauts = () => ({ url: '', cle: '', modeleDefaut: '', defautMode: 'exact', defautExemples: [], themes: [], evenements: {}, formats: { meta: '', linkedin: '' }, redacteur: 'mocky', consignes: '', consignesModeles: {} });

  function lire() {
    try {
      const f = JSON.parse(fs.readFileSync(FICHIER, 'utf8'));
      return { ...defauts(), ...f, consignesModeles: f.consignesModeles && typeof f.consignesModeles === 'object' ? f.consignesModeles : {}, formats: { ...defauts().formats, ...(f.formats || {}) }, themes: Array.isArray(f.themes) ? f.themes : [], evenements: f.evenements && typeof f.evenements === 'object' ? f.evenements : {} };
    } catch {
      return defauts();
    }
  }

  function ecrire(r) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${FICHIER}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(r, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, FICHIER);
  }

  const urlEnv = () => String(process.env.MOCKY_URL || '').trim();
  const cleEnv = () => String(process.env.MOCKY_API_KEY || '').trim();

  function connexion(r = lire()) {
    const brut = urlEnv() || r.url;
    const cle = cleEnv() || r.cle;
    if (!brut || !cle) return null;
    // L'adresse donnée peut être celle de Mocky ou directement celle de son point MCP.
    const base = brut.replace(/\/+$/, '').replace(/\/mcp$/, '');
    return { base, mcp: `${base}/mcp`, cle };
  }

  /** Ce que le navigateur peut voir : jamais la clé. */
  function publics(r = lire()) {
    const { cle, ...reste } = r;
    return {
      ...reste,
      url: urlEnv() || r.url,
      urlSource: urlEnv() ? 'env' : r.url ? 'reglages' : null,
      cle: { definie: Boolean(cleEnv() || cle), source: cleEnv() ? 'env' : cle ? 'reglages' : null, variable: 'MOCKY_API_KEY' },
      pret: Boolean(connexion(r)),
    };
  }

  function modifier(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, t('Corps JSON attendu.'));
    const r = lire();
    if ('url' in body) {
      const url = String(body.url ?? '').trim();
      if (url) {
        let u;
        try { u = new URL(url); } catch { throw new HttpError(400, t('Adresse de Mocky invalide.')); }
        if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, t('L’adresse de Mocky doit commencer par https://.'));
      }
      r.url = url.slice(0, 300);
    }
    if ('cle' in body) {
      const cle = body.cle === null ? '' : String(body.cle).trim();
      if (cle.length > 300 || /\s/.test(cle)) throw new HttpError(400, t('Clé Mocky invalide.'));
      if (cle && !cle.startsWith('mocky_ak_')) throw new HttpError(400, t('Une clé d’assistant Mocky commence par « mocky_ak_ ».'));
      r.cle = cle;
    }
    if ('modeleDefaut' in body) {
      r.modeleDefaut = modeleOuVide(body.modeleDefaut);
      r.defautMode = 'exact';
    }
    if ('defaut' in body) {
      const c = choixDe(body.defaut);
      r.defautMode = c.mode;
      r.modeleDefaut = c.modele;
      r.defautExemples = c.exemples;
    }
    if ('formats' in body) {
      if (!body.formats || typeof body.formats !== 'object') throw new HttpError(400, t('Champ « formats » : { meta, linkedin }.'));
      for (const v of Object.keys(VISUELS)) {
        if (!(v in body.formats)) continue;
        const f = String(body.formats[v] || '');
        if (f && !FORMATS[f]) throw new HttpError(400, t('Format inconnu : {format}', { format: f.slice(0, 40) }));
        r.formats[v] = f;
      }
    }
    if ('redacteur' in body) {
      if (!REDACTEURS.includes(body.redacteur)) throw new HttpError(400, t('Champ « redacteur » : mocky ou calendy.'));
      r.redacteur = body.redacteur;
    }
    if ('consignes' in body) {
      if (typeof body.consignes !== 'string' || body.consignes.length > CONSIGNES_MAX) throw new HttpError(400, t('Les consignes visuelles sont limitées à {n} caractères.', { n: nombre(CONSIGNES_MAX) }));
      r.consignes = body.consignes.trim();
    }
    if ('consignesModeles' in body) {
      const c = body.consignesModeles;
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new HttpError(400, t('Champ « consignesModeles » : un objet { identifiant du modèle: consignes }.'));
      r.consignesModeles = {};
      for (const [id, texte] of Object.entries(c).slice(0, 100)) {
        if (!MODELE_RE.test(id)) throw new HttpError(400, t('Identifiant de modèle invalide : {id}', { id: id.slice(0, 40) }));
        if (typeof texte !== 'string' || texte.length > CONSIGNES_MAX) throw new HttpError(400, t('Les consignes d’un modèle sont limitées à {n} caractères.', { n: nombre(CONSIGNES_MAX) }));
        if (texte.trim()) r.consignesModeles[id] = texte.trim();
      }
    }
    if ('themes' in body) {
      if (!Array.isArray(body.themes) || body.themes.length > 100) throw new HttpError(400, t('Champ « themes » : une liste de 100 règles au plus.'));
      const vus = new Set();
      r.themes = [];
      for (const t of body.themes) {
        const theme = String((t && t.theme) || '').trim().slice(0, 200);
        const c = choixDe(t);
        if (!theme || !choixRempli(c) || vus.has(cleTheme(theme))) continue;
        vus.add(cleTheme(theme));
        r.themes.push(c.mode === 'inspiration' ? { theme, mode: 'inspiration', exemples: c.exemples } : { theme, modele: c.modele });
      }
    }
    if ('evenements' in body) {
      if (!body.evenements || typeof body.evenements !== 'object' || Array.isArray(body.evenements)) throw new HttpError(400, t('Champ « evenements » : un objet { identifiant: modèle }.'));
      r.evenements = {};
      for (const [id, v] of Object.entries(body.evenements).slice(0, 500)) {
        const c = choixDe(v);
        // Un modèle exact reste rangé comme avant (son identifiant seul) ; des exemples, comme un objet.
        if (/^[\w-]{1,64}$/.test(id) && choixRempli(c)) r.evenements[id] = c.mode === 'inspiration' ? { mode: 'inspiration', exemples: c.exemples } : c.modele;
      }
    }
    ecrire(r);
    modelesCache = null;
    return publics(r);
  }

  function modeleOuVide(v) {
    const m = String(v ?? '').trim();
    if (m && !MODELE_RE.test(m)) throw new HttpError(400, t('Identifiant de modèle invalide : {id}', { id: m.slice(0, 40) }));
    return m;
  }

  /**
   * Une façon d'utiliser les modèles : « exact » (UN modèle, recopié fidèlement) ou « inspiration » (jusqu'à quatre
   * modèles donnés comme exemples d'une série : même famille, mise en page libre). Une chaîne seule est un modèle
   * exact, ce qu'étaient toutes les règles avant les exemples.
   */
  function choixDe(v) {
    if (typeof v === 'string' || v === null || v === undefined) return { mode: 'exact', modele: modeleOuVide(v), exemples: [] };
    if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, t('Choix de modèle invalide.'));
    if (v.mode === 'inspiration') {
      if (!Array.isArray(v.exemples)) throw new HttpError(400, t('Champ « exemples » : une liste de modèles.'));
      const exemples = [...new Set(v.exemples.map(modeleOuVide).filter(Boolean))];
      if (exemples.length > EXEMPLES_MAX) throw new HttpError(400, t('{n} exemples au plus.', { n: EXEMPLES_MAX }));
      return { mode: 'inspiration', modele: '', exemples };
    }
    if (v.mode !== undefined && v.mode !== 'exact') throw new HttpError(400, t('Mode inconnu : exact ou inspiration.'));
    return { mode: 'exact', modele: modeleOuVide(v.modele), exemples: [] };
  }
  const choixRempli = (c) => (c.mode === 'inspiration' ? c.exemples.length > 0 : Boolean(c.modele));

  /** Le choix d'un post : celui de son événement, sinon celui de son thème, sinon celui par défaut. */
  function modelePour(post, r = lire()) {
    const avec = (c, raison) => ({ ...choixDe(c), raison });
    if (post.eventId && r.evenements[post.eventId]) return avec(r.evenements[post.eventId], 'evenement');
    const theme = cleTheme(post.atelier);
    const regle = theme && r.themes.find((t) => cleTheme(t.theme) === theme);
    if (regle) return avec(regle.mode === 'inspiration' ? regle : regle.modele, 'theme');
    const defaut = r.defautMode === 'inspiration' ? { mode: 'inspiration', exemples: r.defautExemples || [] } : r.modeleDefaut;
    if (choixRempli(choixDe(defaut))) return avec(defaut, 'defaut');
    return { mode: 'exact', modele: '', exemples: [], raison: 'aucun' };
  }

  /* ------------------------------ client MCP ------------------------------ */

  function erreurMocky(err) {
    if (err instanceof HttpError) return err;
    const m = String((err && err.message) || err || '');
    if ((err && err.code === -32001) || /timed? ?out|délai/i.test(m)) {
      return new HttpError(ERREUR_SERVICE, t('Mocky ne répond pas au serveur de Calendy (délai dépassé). Vérifie que le serveur de Calendy peut joindre cette adresse ; si Calendy et Mocky tournent sur la même machine (Docker, Coolify), essaie l’adresse interne de Mocky, par exemple http://mocky:8787.'));
    }
    if (/401|403|invalid_token|Unauthorized/i.test(m)) return new HttpError(ERREUR_SERVICE, t('Mocky refuse la clé : vérifie la clé d’assistant (lecture + écriture) dans Réglages, onglet Mocky.'));
    if (/404/.test(m)) return new HttpError(ERREUR_SERVICE, t('Mocky ne répond pas à cette adresse : vérifie l’adresse, et que l’administrateur de Mocky a activé les assistants (MCP).'));
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|certificate|abort/i.test(m)) return new HttpError(ERREUR_SERVICE, t('Le serveur de Calendy n’arrive pas à joindre Mocky à cette adresse ({detail}). Si Calendy et Mocky tournent sur la même machine, essaie l’adresse interne de Mocky.', { detail: m.slice(0, 120) }));
    if (/content type|Unexpected token|not valid JSON/i.test(m)) return new HttpError(ERREUR_SERVICE, t('À cette adresse, ce n’est pas le serveur MCP de Mocky qui répond (une page web à la place). Vérifie l’adresse, et que l’administrateur de Mocky a activé les assistants (MCP).'));
    return new HttpError(ERREUR_SERVICE, t('Mocky a répondu par une erreur : {detail}', { detail: m.slice(0, 200) }));
  }

  /** Une connexion MCP le temps d'une série d'appels. Mocky est sans état : rien n'est gardé entre deux séries. */
  async function avecClient(fn) {
    const c = connexion();
    if (!c) throw new HttpError(400, t('Mocky n’est pas configuré : renseigne son adresse et une clé d’assistant dans Réglages, onglet Mocky.'));
    if (clientInjecte) return fn(clientInjecte(c));
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const client = new Client({ name: 'calendy', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(c.mcp), { requestInit: { headers: { Authorization: `Bearer ${c.cle}` } } });
    try {
      await client.connect(transport, { timeout: DELAI_CONNEXION });
    } catch (err) {
      await client.close().catch(() => {});
      throw erreurMocky(err);
    }
    try {
      return await fn({
        async outil(name, args, delai = DELAI_TRAVAIL) {
          let r;
          try {
            // Mocky attend lui-même une quarantaine de secondes avant de rendre la main : on lui en laisse le temps.
            r = await client.callTool({ name, arguments: args }, undefined, { timeout: delai });
          } catch (err) {
            throw erreurMocky(err);
          }
          const texte = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
          if (r.isError) {
            if (/moteur « client »|"client" engine/.test(texte)) {
              throw new HttpError(ERREUR_SERVICE, t('Mocky n’autorise pas l’assistant à écrire le code. Dans Mocky : Admin → Assistants (MCP) → « Qui écrit le code d’un design », choisis « au choix » ou « le modèle de l’assistant ». Sinon, dans Calendy, Réglages → Mocky, choisis « Mocky » pour écrire le visuel.'));
            }
            throw new HttpError(ERREUR_SERVICE, t('Mocky : {detail}', { detail: texte.slice(0, 400) || t('refus sans explication.') }));
          }
          // Les images (la capture du visuel) servent à la vérification visuelle par l'agent.
          const images = (r.content || []).filter((b) => b.type === 'image' && b.data).map((b) => ({ mime: b.mimeType || 'image/jpeg', data: b.data }));
          return { ...(r.structuredContent || {}), texte, images, contenu: r.content || [] };
        },
        async outils() {
          try {
            return (await client.listTools(undefined, { timeout: DELAI_LECTURE })).tools.map((t) => t.name);
          } catch (err) {
            throw erreurMocky(err);
          }
        },
        base: c.base,
      });
    } finally {
      await client.close().catch(() => {});
    }
  }

  /**
   * Mocky signe ses liens avec SON adresse publique ; le serveur de Calendy, lui, joint Mocky à l'adresse des
   * réglages, qui peut être une adresse interne. Le lien est donc ramené à cette adresse (la signature ne porte
   * que sur le chemin et ses paramètres).
   */
  function versBase(url, base) {
    try {
      const u = new URL(url);
      if (!/^\/mcp-export\//.test(u.pathname)) return url;
      return `${new URL(base).origin}${u.pathname}${u.search}`;
    } catch {
      return url;
    }
  }

  async function telecharger(url, attendu) {
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(DELAI_TRAVAIL) });
    } catch (err) {
      throw erreurMocky(err);
    }
    if (!res.ok) throw new HttpError(ERREUR_SERVICE, t('Le fichier {fichier} n’a pas pu être téléchargé depuis Mocky ({code}).', { fichier: attendu, code: res.status }));
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > TELECHARGEMENT_MAX) throw new HttpError(ERREUR_SERVICE, t('Le fichier {fichier} reçu de Mocky est vide ou trop lourd.', { fichier: attendu }));
    return buf;
  }

  /** Les modèles de projet du compte Mocky (gardés une minute : la page des réglages les demande souvent). */
  async function listerModeles({ frais = false } = {}) {
    if (!frais && modelesCache && modelesCache.expire > Date.now()) return modelesCache.liste;
    const out = await avecClient((m) => m.outil('list_templates', {}, DELAI_LECTURE));
    const liste = (out.templates || []).map((t) => ({ id: String(t.id), nom: String(t.name || t.id), ecrans: t.screens || 0 }));
    modelesCache = { liste, expire: Date.now() + 60000 };
    return liste;
  }

  /** Les outils sans lesquels Calendy ne peut rien faire : absents, c'est que ce Mocky tourne sur une version antérieure. */
  const OUTILS_REQUIS = ['list_templates', 'create_design', 'add_screen', 'get_design', 'edit_design', 'export_screen'];

  async function tester() {
    const offerts = await avecClient((m) => m.outils());
    const manquants = OUTILS_REQUIS.filter((n) => !offerts.includes(n));
    if (manquants.length) {
      const ecriture = ['create_design', 'add_screen', 'edit_design'].every((n) => manquants.includes(n)) && !manquants.includes('get_design');
      throw new HttpError(ERREUR_SERVICE, ecriture && !manquants.includes('list_templates')
        ? t('La clé Mocky est en « Lecture seule » : crée une clé « Lecture + écriture » dans Mocky (Réglages → Assistants connectés).')
        : t('Connexion réussie, mais ce Mocky ne propose pas : {manquants}. Il tourne sur une version antérieure aux exports et aux modèles (pull request « MCP : export PNG / PPTX Canva et nouveau projet depuis un modèle »). Dans Coolify, relance un déploiement depuis la branche main qui RECONSTRUIT l’image (pas un simple redémarrage). Outils proposés aujourd’hui : {offerts}.', { manquants: manquants.join(', '), offerts: offerts.join(', ') || t('aucun') }));
    }
    if (lire().redacteur === 'calendy' && !offerts.includes('submit_screen')) {
      throw new HttpError(ERREUR_SERVICE, t('Connexion réussie, mais ce Mocky ne laisse pas l’assistant écrire le code, et Calendy est réglé pour l’écrire. Dans Mocky : Admin → Assistants (MCP) → « Qui écrit le code d’un design », choisis « au choix » ou « le modèle de l’assistant ». Ou choisis ici « Mocky » pour écrire le visuel.'));
    }
    const liste = await listerModeles({ frais: true });
    return { ok: true, message: liste.length ? tn(liste.length, 'Connexion réussie : {n} modèle de projet dans ce compte Mocky.', 'Connexion réussie : {n} modèles de projet dans ce compte Mocky.') : t('Connexion réussie, mais ce compte Mocky n’a encore aucun modèle de projet (dans Mocky : Exporter → Enregistrer comme modèle).'), modeles: liste };
  }

  /* ------------------------------ tâches ------------------------------ */

  const vueTache = (x) => ({ id: x.id, postId: x.postId, visuel: x.visuel, action: x.action, etat: x.etat, etape: x.etape, message: x.message, remarques: x.remarques || [], debut: x.debut, fin: x.fin || null });

  function listerTaches() {
    return [...taches.values()].sort((a, b) => b.debut - a.debut).map(vueTache);
  }

  function lireTache(id) {
    const tache = taches.get(String(id));
    if (!tache) throw new HttpError(404, t('Tâche inconnue (le serveur a peut-être redémarré).'));
    return vueTache(tache);
  }

  /** Le texte que Mocky lit comme le CONTENU du visuel (pas une consigne). */
  function briefDe(post, visuel) {
    const ev = post.eventId ? nomEvenement(post.eventId) : '';
    const legende = String(post.description || '').replace(/\s+\n/g, '\n').trim();
    const parties = [
      `Visuel du post ${VISUELS[visuel].libelle} « ${post.titre} »${nomStructure() ? `, pour ${nomStructure()}` : ''}.`,
      `Publication le ${post.datePublication}${post.heure ? ` à ${post.heure.replace(':', 'h')}` : ''}.`,
      ev ? `Événement : ${ev}.` : '',
      post.angle ? `Angle : ${post.angle}` : '',
      legende ? `Texte du post (le visuel en reprend l’essentiel, pas tout) :\n${legende.slice(0, 1800)}` : '',
      post.imageIdee ? `Idée d’image : ${post.imageIdee}` : '',
    ];
    return parties.filter(Boolean).join('\n').slice(0, 3900);
  }

  /** Attend la fin d'un travail Mocky : chaque appel à get_design attend lui-même une quarantaine de secondes. */
  /**
   * Quand Mocky attend le code (moteur « client ») : l'agent de Calendy l'écrit à partir des règles de Mocky, des
   * consignes visuelles et de la consigne de copie, puis le renvoie. Une erreur de rendu revient corriger CETTE erreur.
   */
  /**
   * Les consignes d'un visuel : celles du modèle utilisé d'abord (un modèle carré Instagram et un modèle LinkedIn
   * n'ont pas les mêmes règles), puis les consignes générales, valables pour tous.
   */
  function consignesPour(choix, r = lire()) {
    const c = typeof choix === 'string' || !choix ? { mode: 'exact', modele: choix || '', exemples: [] } : choix;
    // Des exemples : les consignes de chacun, toutes données (elles décrivent la même série).
    const ids = c.mode === 'inspiration' ? c.exemples : [c.modele];
    const propres = ids.map((id) => id && r.consignesModeles[id]).filter(Boolean);
    const titre = c.mode === 'inspiration' ? 'Pour ces exemples' : 'Pour ce modèle';
    return [propres.length ? `${titre} :\n${propres.join('\n')}` : '', r.consignes ? (propres.length ? `Pour tous les visuels :\n${r.consignes}` : r.consignes) : ''].filter(Boolean).join('\n\n');
  }

  function ecrivain(r0, modele) {
    const reglages = lire();
    const historique = [];
    let contrat = null;
    return async (r) => {
      if (!ecrireCode) throw new HttpError(ERREUR_SERVICE, t('L’agent IA de Calendy n’est pas disponible pour écrire le visuel.'));
      if (!contrat) {
        contrat = decouperContrat(r.texte || r0.texte);
        if (!contrat) throw new HttpError(ERREUR_SERVICE, t('Mocky a demandé le code sans donner ses règles : réessaie.'));
        historique.push({ role: 'user', content: contrat.demande });
      } else {
        historique.push({ role: 'user', content: `Le code envoyé ne s'affiche pas. Erreur de rendu :\n${String(r.renderError || r.texte || '').slice(0, 2000)}\n\nCorrige CETTE erreur seulement, sans rien changer d'autre, et renvoie le composant complet.` });
      }
      const consignes = consignesPour(modele, reglages);
      const systeme = [contrat.regles, consignes ? `CONSIGNES VISUELLES DE L'UTILISATEUR (à respecter) :\n${consignes}` : '', CONSIGNE_COPIE].filter(Boolean).join('\n\n');
      const code = await ecrireCode({ systeme, messages: historique });
      if (!code.trim()) throw new HttpError(ERREUR_SERVICE, t('L’agent IA n’a pas écrit de code pour ce visuel.'));
      historique.push({ role: 'assistant', content: code });
      return code.slice(0, 300000);
    };
  }

  /** Les défauts à corriger que l'agent voit sur la capture, ou null si tout va bien. Deux corrections au plus. */
  const CORRECTIONS_MAX = 2;
  const CONSIGNE_VERIFICATION = `VÉRIFICATION VISUELLE. Tu compares la capture d'un visuel de réseau social au modèle dont il est une copie.
Image MODÈLE : la mise en page de référence (son texte est celui d'un autre post, c'est normal). Image VISUEL : le visuel à vérifier.
Relève UNIQUEMENT les défauts de mise en forme du VISUEL : texte qui déborde, se coupe, ou passe sur deux lignes alors que le modèle tient sur une ; blocs, pastilles ou cadres qui n'ont pas les mêmes largeurs, hauteurs ou alignements que dans le modèle ; texte mal aligné dans sa pastille ; soulignement, filet ou décor décalé par rapport à son texte ; icônes de styles ou de tailles différents ; élément du modèle qui manque ; contraste illisible.
Ne commente ni le contenu, ni la photo, ni les couleurs choisies par le modèle.
Si rien n'est à corriger, réponds exactement : OK
Sinon, réponds par une consigne de modification pour un designer, courte et précise, en liste, qui dit quoi changer et où (par exemple : « Mets les trois pastilles à la même largeur que la plus large, texte sur une ligne »). Pas d'autre texte.`;

  /**
   * La photo du post, choisie par l'agent comme Claude Desktop le fait : des mots de recherche EN ANGLAIS tirés du
   * post (la photothèque libre de Mocky ne comprend bien que l'anglais), les miniatures regardées, une photo gardée
   * ou aucune, ajoutée à la bibliothèque Mocky. Sans elle, Mocky cherchait avec l'idée d'image en français, ne
   * trouvait souvent rien, et le visuel recevait une illustration dessinée à la place d'une photo.
   * Renvoie { photo, sujet, note } ; jamais d'erreur : sans photo, Mocky fera avec `sujet`.
   */
  const ORIENTATIONS = { 'social-square': 'square', 'social-portrait': 'portrait', 'social-story': 'portrait', 'social-landscape': 'landscape' };
  async function choisirPhoto(m, post, visuel, modele, tache, reglages) {
    if (!ecrireCode) return {};
    tache.etape = t('Recherche d’une photo');
    const sujetFr = [post.imageIdee && `Idée d'image : ${post.imageIdee}`, `Titre du post : ${post.titre}`, post.atelier && `Atelier ou thème : ${post.atelier}`].filter(Boolean).join('\n');
    let requete = '';
    try {
      requete = (await ecrireCode({
        systeme: 'Tu prépares la recherche d’une photo libre de droits (Pexels, Pixabay) pour un post de réseau social. Réponds par 3 à 6 mots-clés EN ANGLAIS décrivant ce que la photo doit MONTRER (des objets, un lieu, une action ; jamais de texte ni de logo), sur une seule ligne, sans guillemets ni autre texte.',
        messages: [{ role: 'user', content: sujetFr }],
      })).split('\n')[0].replace(/["«»]/g, '').trim().slice(0, 120);
    } catch {
      return {};
    }
    if (!requete) return {};
    const format = reglages.formats[visuel] || (visuel === 'linkedin' ? 'social-landscape' : 'social-portrait');
    let res;
    try {
      res = await m.outil('search_free_images', { query: requete, orientation: ORIENTATIONS[format] || 'square' }, DELAI_LECTURE);
    } catch (err) {
      return { sujet: requete, note: /not available|pas disponible/i.test(err.message) ? t('Les photos libres ne sont pas ouvertes à ce compte Mocky (Admin → Fournisseurs) : Mocky a fait sans photo choisie.') : t('Recherche de photo impossible ({detail}).', { detail: err.message.slice(0, 120) }) };
    }
    // Chaque candidate arrive en deux blocs : sa miniature, puis « id — titre ».
    const candidates = [];
    let miniature = null;
    for (const b of res.contenu || []) {
      if (b.type === 'image' && b.data) miniature = { mime: b.mimeType || 'image/jpeg', data: b.data };
      else if (b.type === 'text' && miniature) {
        const id = String(b.text || '').split(' — ')[0].trim();
        if (id) candidates.push({ id, miniature });
        miniature = null;
      }
    }
    if (!candidates.length) return { sujet: requete, note: t('Aucune photo libre trouvée pour {requete}.', { requete: guillemets(requete) }) };
    const choix = candidates.slice(0, 8);
    let reponse = '';
    try {
      reponse = await ecrireCode({
        systeme: `Tu choisis LA photo d’un post de réseau social parmi des photos libres. Garde celle qui a un rapport direct avec le sujet, lumineuse, sans texte incrusté, sans personne reconnaissable de face. Si aucune ne convient, réponds AUCUNE. Sinon réponds uniquement par le numéro de la photo.${consignesPour(modele, reglages) ? `\nConsignes visuelles de l'utilisateur :\n${consignesPour(modele, reglages)}` : ''}`,
        messages: [{ role: 'user', content: [{ type: 'text', text: sujetFr }, ...choix.flatMap((c, i) => [{ type: 'text', text: `Photo ${i + 1} :` }, { type: 'image', ...c.miniature }]), { type: 'text', text: 'Quelle photo ? Réponds par son numéro, ou AUCUNE.' }] }],
      });
    } catch {
      return { sujet: requete };
    }
    const n = Number((reponse.match(/\d+/) || [])[0]);
    if (/AUCUNE/i.test(reponse) || !n || !choix[n - 1]) return { sujet: requete, note: t('Aucune photo libre ne convenait : Mocky a fait sans photo choisie.') };
    try {
      tache.etape = t('Ajout de la photo');
      const ajout = await m.outil('add_image', { free_image_id: choix[n - 1].id, use: (post.imageIdee || post.titre).slice(0, 200) }, DELAI_LECTURE);
      if (!ajout.image_id) return { sujet: requete };
      return { photo: { image_id: ajout.image_id, use: 'la photo principale du post' }, sujet: requete };
    } catch {
      return { sujet: requete };
    }
  }

  const CONSIGNE_VERIFICATION_SEULE = `VÉRIFICATION VISUELLE. Tu vérifies la capture d'un visuel de réseau social (image VISUEL).
Relève UNIQUEMENT ses défauts de mise en forme : texte qui déborde, se coupe ou passe à la ligne au mauvais endroit ; blocs, pastilles ou cadres de largeurs ou d'alignements incohérents ; texte mal aligné dans sa pastille ; soulignement, filet ou décor décalé par rapport à son texte ; icônes de styles ou de tailles différents ; contraste illisible ; consigne de l'utilisateur non respectée.
Ne commente ni le contenu ni la photo.
Si rien n'est à corriger, réponds exactement : OK
Sinon, réponds par une consigne de modification pour un designer, courte et précise, en liste, qui dit quoi changer et où. Pas d'autre texte.`;

  async function verifier(m, fini, tache, modeleId) {
    if (!ecrireCode) return null;
    let lien = null;
    let capture = fini.images && fini.images[0];
    for (let tour = 0; tour < CORRECTIONS_MAX; tour++) {
      tache.etape = t('L’agent IA vérifie le visuel');
      let modele = null;
      try {
        const projet = await m.outil('get_project', { project_id: fini.projectId }, DELAI_LECTURE);
        const ecrans = Array.isArray(projet.screens) ? projet.screens : [];
        const nouveau = ecrans.find((s) => s.id === fini.screenId);
        const autres = ecrans.filter((s) => s.id !== fini.screenId);
        const memeFormat = autres.filter((s) => nouveau && s.width === nouveau.width && s.height === nouveau.height);
        const choisi = (memeFormat.length ? memeFormat : autres).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))[0];
        if (choisi) modele = ((await m.outil('get_screenshot', { project_id: fini.projectId, screen_id: choisi.id })).images || [])[0] || null;
        if (!capture) capture = ((await m.outil('get_screenshot', { project_id: fini.projectId, screen_id: fini.screenId })).images || [])[0] || null;
      } catch {
        return lien; // une vérification impossible ne doit pas coûter le visuel
      }
      const seul = modeleId && modeleId.mode === 'inspiration';
      if (!capture || (!modele && !seul)) return lien;
      const consignes = consignesPour(modeleId);
      // Des exemples : pas de modèle à comparer, le visuel est vérifié seul (débordements, alignements, consignes).
      const images = modele && !seul
        ? [{ type: 'text', text: 'MODÈLE :' }, { type: 'image', ...modele }, { type: 'text', text: 'VISUEL :' }, { type: 'image', ...capture }]
        : [{ type: 'text', text: 'VISUEL :' }, { type: 'image', ...capture }];
      const avis = await ecrireCode({
        systeme: [seul ? CONSIGNE_VERIFICATION_SEULE : CONSIGNE_VERIFICATION, consignes ? `Consignes visuelles de l'utilisateur :\n${consignes}` : ''].filter(Boolean).join('\n\n'),
        messages: [{ role: 'user', content: [...images, { type: 'text', text: 'Ce visuel a-t-il des défauts de mise en forme à corriger ?' }] }],
      }).catch(() => 'OK');
      if (/^\s*OK\b/i.test(avis) || !avis.trim()) return lien;
      tache.etape = t('Correction de la mise en forme ({n}/{max})', { n: tour + 1, max: CORRECTIONS_MAX });
      const r = await m.outil('edit_design', {
        project_id: fini.projectId,
        screen_id: fini.screenId,
        instruction: `Corrige uniquement ces défauts de mise en forme, sans changer les textes, les couleurs ni le reste du visuel :\n${avis.trim().slice(0, 3500)}`,
      });
      const corrige = await attendre(m, r, tache, modeleId);
      lien = corrige.link || lien;
      capture = (corrige.images && corrige.images[0]) || null;
    }
    return lien;
  }

  async function attendre(m, reponse, tache, modele = '') {
    const limite = Date.now() + ATTENTE_MAX;
    let r = reponse;
    let ecrire = null;
    while (r.status !== 'done') {
      if (r.status === 'awaiting_code' && lire().redacteur === 'calendy') {
        ecrire = ecrire || ecrivain(r, modele);
        tache.etape = t('L’agent IA écrit le visuel');
        const code = await ecrire(r);
        tache.etape = t('Mocky vérifie le code');
        r = await m.outil('submit_screen', { job_id: r.jobId, code });
        continue;
      }
      if (r.status === 'failed') throw new HttpError(ERREUR_SERVICE, t('Mocky n’a pas pu faire le visuel : {detail}', { detail: String(r.error || r.texte || '').slice(0, 300) }));
      if (r.status === 'needs_clarification') throw new HttpError(ERREUR_SERVICE, t('Mocky demande plus de précisions : complète la description, l’angle ou l’idée d’image du post, puis réessaie.'));
      if (r.status === 'awaiting_code') throw new HttpError(ERREUR_SERVICE, t('Ce compte Mocky fait écrire le code par l’assistant : dans Mocky, Réglages → Assistants connectés, choisis « Le modèle de Mocky ».'));
      if (!r.jobId) throw new HttpError(ERREUR_SERVICE, t('Réponse inattendue de Mocky : {detail}', { detail: String(r.texte || '').slice(0, 200) }));
      if (Date.now() > limite) throw new HttpError(ERREUR_SERVICE, t('Mocky met trop de temps : le visuel sera peut-être dans Mocky plus tard ; utilise alors « Mettre à jour l’image du post ».'));
      tache.etape = r.progress ? t('Mocky travaille ({avancement})', { avancement: String(r.progress).slice(0, 40) }) : t('Mocky travaille');
      r = await m.outil('get_design', { job_id: r.jobId });
    }
    if (!r.projectId || !r.screenId) throw new HttpError(ERREUR_SERVICE, t('Mocky n’a pas dit quel écran il a fait.'));
    return r;
  }

  async function exporter(m, projectId, screenId, tache) {
    tache.etape = t('Export du PNG');
    const png = await m.outil('export_screen', { project_id: projectId, screen_id: screenId, format: 'png' });
    if (!png.download) throw new HttpError(ERREUR_SERVICE, t('Mocky n’a pas donné de lien vers le PNG.'));
    if (!/\.png$/i.test(png.filename || '')) throw new HttpError(ERREUR_SERVICE, t('Ce visuel a plusieurs pages : Calendy ne garde qu’une image par visuel Mocky pour l’instant.'));
    const pngOctets = await telecharger(versBase(png.download, m.base), 'PNG');
    tache.etape = t('Export du fichier Canva');
    const pptx = await m.outil('export_screen', { project_id: projectId, screen_id: screenId, format: 'pptx-edit' });
    if (!pptx.download) throw new HttpError(ERREUR_SERVICE, t('Mocky n’a pas donné de lien vers le fichier Canva.'));
    const pptxOctets = await telecharger(versBase(pptx.download, m.base), 'Canva (.pptx)');
    return { png: pngOctets, pptx: pptxOctets, nomCanva: String(pptx.filename || 'visuel - Canva.pptx').slice(0, 160) };
  }

  async function executer(tache, demande) {
    const { postId, visuel, action } = tache;
    await avecClient(async (m) => {
      const post = lirePost(postId);
      const existant = post.mocky && post.mocky.visuels && post.mocky.visuels[visuel];
      let projectId;
      let screenId;
      let lien;
      let modele = (post.mocky && post.mocky.modele) || '';
      let choix = { mode: (post.mocky && post.mocky.mode) || 'exact', modele, exemples: (post.mocky && post.mocky.exemples) || [] };
      if (action === 'creer') {
        // Refaire un visuel dans le projet du post : le choix reste celui du projet, même si les règles ont changé depuis.
        choix = demande.choix || (post.mocky && post.mocky.projet ? choix : modelePour(post));
        modele = choix.mode === 'exact' ? choix.modele : '';
        const reglages = lire();
        const commun = {
          brief: briefDe(post, visuel),
          screen_type: VISUELS[visuel].ecran,
          screen_name: `${post.titre} · ${VISUELS[visuel].court}`.slice(0, 80),
          kind: `Post ${VISUELS[visuel].libelle}`,
          audience: nomStructure() ? `Les abonnés de ${nomStructure()}` : undefined,
          // « client » : Mocky prépare tout et c'est l'agent de Calendy qui écrit le code (voir ecrivain).
          engine: reglages.redacteur === 'calendy' ? 'client' : 'mocky',
          ...(reglages.formats[visuel] ? { page_format: reglages.formats[visuel] } : {}),
          ...(consignesPour(choix, reglages) ? { style: consignesPour(choix, reglages).slice(0, 300) } : {}),
          ...(post.imageIdee ? { picture_subject: post.imageIdee.slice(0, 300) } : {}),
        };
        if (reglages.redacteur === 'calendy') {
          const { photo, sujet, note } = await choisirPhoto(m, post, visuel, choix, tache, reglages);
          if (photo) commun.images = [photo];
          else if (sujet) commun.picture_subject = sujet; // en anglais : Mocky cherche ou génère mieux
          if (note) tache.remarques.push(note);
        }
        let r = null;
        const projet = post.mocky && post.mocky.projet;
        if (projet) {
          // Le projet de ce post existe déjà (l'autre réseau, ou une version précédente) : on y ajoute l'écran.
          tache.etape = t('Ajout de l’écran au projet du post');
          try {
            // follow_layout : même composition que le visuel déjà fait dans ce projet (ou que le modèle).
            r = await m.outil('add_screen', {
              ...commun,
              project_id: projet,
              ...(choix.mode === 'inspiration' ? { follow_layout: false, inspiration_ids: choix.exemples } : { follow_layout: true }),
            });
          } catch (err) {
            if (!/projet|project/i.test(err.message)) throw err;
            r = null; // le projet a été supprimé dans Mocky : on en recrée un
          }
        }
        if (!r) {
          tache.etape = modele ? t('Nouveau projet à partir du modèle') : t('Nouveau projet');
          const exemples = choix.mode === 'inspiration' ? choix.exemples : [];
          r = await m.outil('create_design', { ...commun, project_name: `${post.datePublication} · ${post.titre}`.slice(0, 120), ...(modele ? { template_id: modele } : {}), ...(exemples.length ? { inspiration_ids: exemples } : {}) });
        }
        const fini = await attendre(m, r, tache, choix);
        // Ce que Mocky signale (pas de photo trouvée, texte coupé…) : montré à la fin de la tâche.
        for (const n of Array.isArray(fini.notes) ? fini.notes : []) if (n && !tache.remarques.includes(n)) tache.remarques.push(String(n).slice(0, 300));
        ({ projectId, screenId } = { projectId: fini.projectId, screenId: fini.screenId });
        lien = fini.link;
        // Comme Claude Desktop qui « contrôle la capture » : l'agent compare le visuel au modèle et fait corriger.
        if (reglages.redacteur === 'calendy') lien = (await verifier(m, fini, tache, choix)) || lien;
      } else {
        if (!existant || !post.mocky.projet) throw new HttpError(409, t('Ce visuel n’a pas encore été créé avec Mocky.'));
        projectId = post.mocky.projet;
        screenId = existant.ecran;
        lien = existant.lien;
        if (action === 'modifier') {
          tache.etape = t('Modification dans Mocky');
          const r = await m.outil('edit_design', { project_id: projectId, screen_id: screenId, instruction: demande.instruction });
          const fini = await attendre(m, r, tache);
          lien = fini.link || lien;
        }
      }
      const fichiers = await exporter(m, projectId, screenId, tache);
      tache.etape = t('Enregistrement dans Calendy');
      // Les liens montrés à l'utilisateur sont ceux de Mocky (son adresse publique), jamais l'adresse interne des réglages.
      const lienProjet = (lien && lien.replace(/\?.*$/, '')) || (post.mocky && post.mocky.lien) || `${m.base}/p/${encodeURIComponent(projectId)}`;
      appliquer(postId, visuel, { ...fichiers, projet: projectId, ecran: screenId, lien, lienProjet, modele, mode: choix.mode, exemples: choix.mode === 'inspiration' ? choix.exemples : [], action });
    });
  }

  /** Lance une tâche et rend la main tout de suite : l'interface suit son avancement. */
  function lancer(postId, body) {
    const b = body && typeof body === 'object' ? body : {};
    const visuel = b.visuel;
    if (!VISUELS[visuel]) throw new HttpError(400, t('Champ « visuel » : meta (Instagram + Facebook) ou linkedin.'));
    const action = b.action || 'creer';
    if (!['creer', 'modifier', 'reprendre'].includes(action)) throw new HttpError(400, t('Champ « action » : creer, modifier ou reprendre.'));
    const demande = {};
    if (action === 'modifier') {
      demande.instruction = String(b.instruction || '').trim();
      if (!demande.instruction) throw new HttpError(400, t('Dis ce qu’il faut changer dans le visuel.'));
      if (demande.instruction.length > 4000) throw new HttpError(400, t('La demande de modification est limitée à 4 000 caractères.'));
    }
    if (action === 'creer' && 'modele' in b) demande.choix = choixDe(b.modele);
    if (action === 'creer' && b.choix) demande.choix = choixDe(b.choix);
    if (!connexion()) throw new HttpError(400, t('Mocky n’est pas configuré : renseigne son adresse et une clé d’assistant dans Réglages, onglet Mocky.'));
    const post = lirePost(postId);
    const reseaux = visuel === 'meta' ? ['Instagram', 'Facebook'] : ['LinkedIn'];
    if (action === 'creer' && !post.plateformes.some((p) => reseaux.includes(p))) throw new HttpError(400, t('Ce post n’est pas prévu sur {reseaux}.', { reseaux: t(VISUELS[visuel].libelle) }));
    const enCours = [...taches.values()].find((t) => t.etat === 'en_cours');
    if (enCours) throw new HttpError(409, t('Mocky travaille déjà sur un visuel : attends qu’il ait fini (Mocky fait un design à la fois).'));
    const refait = action === 'creer' && Boolean(post.mocky && post.mocky.visuels && post.mocky.visuels[visuel]);
    const tache = { id: crypto.randomUUID(), postId: post.id, visuel, action, refait, etat: 'en_cours', etape: t('Connexion à Mocky'), message: '', remarques: [], debut: Date.now() };
    taches.set(tache.id, tache);
    const anciennes = [...taches.values()].sort((a, b2) => b2.debut - a.debut).slice(TACHES_GARDEES);
    anciennes.forEach((t) => taches.delete(t.id));
    executer(tache, demande).then(
      () => {
        tache.etat = 'fini';
        tache.etape = '';
        // Ce .then garde la langue de la requête qui a lancé la tâche : le message est dans celle de la personne.
        tache.message = action === 'modifier' ? t('Visuel modifié dans Mocky et mis à jour.') : action === 'reprendre' ? t('Image du post mise à jour depuis Mocky.') : tache.refait ? t('Visuel refait avec Mocky.') : t('Visuel créé avec Mocky.');
        if (tache.remarques.length) tache.message += ` ${t('Remarques : {remarques}', { remarques: tache.remarques.slice(0, 3).join(' ') })}`;
        tache.fin = Date.now();
      },
      (err) => {
        tache.etat = 'echec';
        tache.message = err instanceof HttpError ? err.message : erreurMocky(err).message;
        tache.fin = Date.now();
        if (!(err instanceof HttpError)) console.error('Mocky :', err && err.message);
      },
    );
    return { status: 202, body: vueTache(tache) };
  }

  return { publics, modifier, tester, listerModeles, modelePour: (post) => modelePour(post), lancer, listerTaches, lireTache, VISUELS, FORMATS };
}

module.exports = { creerMocky, cleTheme, decouperContrat };
