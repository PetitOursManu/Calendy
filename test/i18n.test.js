'use strict';
/*
 * Version anglaise des textes du serveur : X-Calendy-Lang (fr | en), sinon Accept-Language, sinon français.
 * Sans indication de langue, tout reste en français, exactement comme avant.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const i18n = require('../i18n.js');
const EN = require('../i18n-en.js');

const RACINE = path.join(__dirname, '..');
const TOKEN = 'jeton-i18n-0123456789';
const PORT = 5300 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;

let child;
let dataDir;
let fournisseur;
let reponses = [];
let requetes = [];

const EN_TETE = { 'X-Calendy-Lang': 'en' };

async function api(method, url, body, { headers = {}, token = TOKEN } = {}) {
  const res = await fetch(BASE + url, {
    method,
    redirect: 'manual',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { /* pas du JSON */ }
  return { status: res.status, json, buf, text: buf.toString('utf8'), headers: res.headers };
}

const claude = (...content) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'x', stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 1, output_tokens: 1 } });

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendy-i18n-'));
  // Un faux fournisseur d'IA (API Claude) : il note les requêtes et rend les réponses préparées par chaque test.
  fournisseur = http.createServer((req, res) => {
    const morceaux = [];
    req.on('data', (c) => morceaux.push(c));
    req.on('end', () => {
      requetes.push({ url: req.url, body: morceaux.length ? JSON.parse(Buffer.concat(morceaux)) : null });
      const r = reponses.shift() || claude({ type: 'text', text: '(fin)' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    });
  });
  await new Promise((r) => fournisseur.listen(0, '127.0.0.1', r));
  const env = { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, CALENDY_TOKEN: TOKEN, CALENDY_NO_SEED: '1', CALENDY_ANTHROPIC_URL: `http://127.0.0.1:${fournisseur.address().port}` };
  for (const v of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_BASE_URL', 'CALENDY_HISTORIQUE_MAX', 'CALENDY_PUBLIC_URL', 'MOCKY_URL', 'MOCKY_API_KEY']) delete env[v];
  child = spawn(process.execPath, [path.join(RACINE, 'server.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => String(d).includes('prêt') && resolve());
    child.on('exit', (code) => reject(new Error(`serveur arrêté (code ${code})`)));
    setTimeout(() => reject(new Error('démarrage trop long')), 30000).unref();
  });
});

after(() => {
  child.kill();
  fournisseur.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => { reponses = []; requetes = []; });

/* ---------------- i18n.js ---------------- */

test('i18n.js : français hors requête, anglais dans avecLangue, y compris après un délai', async () => {
  assert.equal(i18n.langueCourante(), 'fr');
  assert.equal(i18n.t('Post introuvable.'), 'Post introuvable.');
  assert.equal(i18n.avecLangue('en', () => i18n.t('Post introuvable.')), 'Post not found.');
  assert.equal(i18n.avecLangue('de', () => i18n.langueCourante()), 'fr', 'langue inconnue : français');
  // Le travail qui continue après coup (minuterie, promesse) garde la langue de celui qui l'a lancé.
  const plusTard = i18n.avecLangue('en', () => new Promise((r) => setTimeout(() => r(i18n.t('Événement introuvable.')), 10)));
  assert.equal(i18n.t('Événement introuvable.'), 'Événement introuvable.');
  assert.equal(await plusTard, 'Event not found.');
  // Pluriel : français dès que n > 1, anglais dès que n ≠ 1.
  const tn = (n) => i18n.tn(n, '{n} post ressorti des archives', '{n} posts ressortis des archives');
  assert.deepEqual([tn(0), tn(1), tn(2)], ['0 post ressorti des archives', '1 post ressorti des archives', '2 posts ressortis des archives']);
  assert.deepEqual(i18n.avecLangue('en', () => [tn(0), tn(1), tn(2)]), ['0 posts restored from the archive', '1 post restored from the archive', '2 posts restored from the archive']);
  assert.equal(i18n.guillemets('Titre'), '« Titre »');
  assert.equal(i18n.avecLangue('en', () => i18n.guillemets('Title')), '“Title”');
  assert.equal(i18n.avecLangue('en', () => i18n.dateLongue('2026-10-03')), '3 October 2026');
  assert.equal(i18n.dateLongue('2026-11-01'), '1er novembre 2026');
});

test('langueRequete : X-Calendy-Lang, sinon Accept-Language, sinon français', () => {
  const l = (headers) => i18n.langueRequete({ headers });
  assert.equal(l({}), 'fr');
  assert.equal(l({ 'accept-language': '*' }), 'fr', 'ce qu’envoie fetch dans Node');
  assert.equal(l({ 'accept-language': 'en-US,en;q=0.9' }), 'en');
  assert.equal(l({ 'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8' }), 'fr');
  assert.equal(l({ 'accept-language': 'fr;q=0.5,en-GB;q=0.8' }), 'en');
  assert.equal(l({ 'x-calendy-lang': 'en' }), 'en');
  assert.equal(l({ 'x-calendy-lang': 'fr', 'accept-language': 'en' }), 'fr', 'l’interface décide');
  assert.equal(l({ 'x-calendy-lang': 'de', 'accept-language': 'en' }), 'en', 'valeur inconnue : Accept-Language');
});

/* ---------------- dictionnaire ---------------- */

test('chaque clé littérale passée à t( / tn( dans le serveur a sa traduction anglaise', () => {
  const lit = String.raw`(['"\x60])((?:\\.|(?!\1)[^\\])*)\1`;
  const lire = (m, i) => (m[i] === '`' ? m[i + 1] : JSON.parse(`"${m[i + 1].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));
  // kosmy-board-users.js appelle le traducteur de Calendy `traduire` (son `t` est celui des textes du protocole).
  const sources = { 'server.js': 't', 'agent.js': 't', 'mocky.js': 't', 'envois-mocky.js': 't', 'kosmy-board.js': 't', 'i18n.js': 't', 'kosmy-board-users.js': 'traduire' };
  const manquantes = [];
  let total = 0;
  for (const [fichier, nom] of Object.entries(sources)) {
    const code = fs.readFileSync(path.join(RACINE, fichier), 'utf8');
    const reT = new RegExp(String.raw`(?<![\w.])${nom}\(\s*` + lit, 'g');
    for (const m of code.matchAll(reT)) {
      if (m[1] === '`' && m[2].includes('${')) continue;
      total += 1;
      const cle = lire(m, 1);
      if (typeof EN[cle] !== 'string') manquantes.push(`${fichier} : t(${JSON.stringify(cle)})`);
    }
    if (nom !== 't') continue;
    const reTn = new RegExp(String.raw`(?<![\w.])tn\([^,]+,\s*` + lit + String.raw`\s*,\s*` + lit, 'g');
    for (const m of code.matchAll(reTn)) {
      total += 1;
      const cle = lire(m, 1);
      if (!Array.isArray(EN[cle]) || EN[cle].length !== 2) manquantes.push(`${fichier} : tn(${JSON.stringify(cle)}) attend une paire [un, plusieurs]`);
    }
  }
  assert.ok(total > 300, `${total} clés trouvées seulement : l’analyse des sources ne marche plus`);
  assert.deepEqual(manquantes, []);
});

test('chaque traduction garde les mêmes {variables} que le texte français', () => {
  const variables = (s) => [...new Set(String(s).match(/\{\w+\}/g) || [])].sort().join(' ');
  const ecarts = [];
  for (const [cle, valeur] of Object.entries(EN)) {
    for (const v of Array.isArray(valeur) ? valeur : [valeur]) {
      if (typeof v !== 'string') ecarts.push(`${cle} : pas un texte`);
      else if (variables(v) !== variables(cle)) ecarts.push(`${cle} → ${v}`);
    }
  }
  assert.deepEqual(ecarts, []);
});

/* ---------------- API ---------------- */

test('sans indication de langue : français, comme avant', async () => {
  const r = await api('POST', '/api/posts', { datePublication: '2030-10-03', plateformes: ['Instagram'] });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'Le champ « titre » est obligatoire.');
  const etoile = await api('GET', '/api/posts/po-absent', undefined, { headers: { 'Accept-Language': '*' } });
  assert.deepEqual([etoile.status, etoile.json.error], [404, 'Post introuvable.']);
  const etat = await api('GET', '/api/state');
  assert.equal(etat.json.statuts.idee, 'Idée à valider');
});

test('X-Calendy-Lang: en : erreurs de validation, 404, 401 et libellés des statuts en anglais', async () => {
  const r = await api('POST', '/api/posts', { datePublication: '2030-10-03', plateformes: ['Instagram'] }, { headers: EN_TETE });
  assert.deepEqual([r.status, r.json.error], [400, 'The “titre” field is required.']);
  const reseau = await api('POST', '/api/posts', { titre: 'x', datePublication: '2030-10-03', plateformes: ['Myspace'] }, { headers: EN_TETE });
  assert.equal(reseau.json.error, 'Unknown network: “Myspace”. Possible values: Instagram, Facebook, LinkedIn.');
  const absent = await api('GET', '/api/posts/po-absent', undefined, { headers: EN_TETE });
  assert.deepEqual([absent.status, absent.json.error], [404, 'Post not found.']);
  const route = await api('GET', '/api/nulle-part', undefined, { headers: EN_TETE });
  assert.deepEqual([route.status, route.json.error], [404, 'Unknown route.']);
  const sansJeton = await api('GET', '/api/state', undefined, { headers: EN_TETE, token: '' });
  assert.deepEqual([sansJeton.status, sansJeton.json.error], [401, 'Access token missing or invalid.']);
  const etat = await api('GET', '/api/state', undefined, { headers: EN_TETE });
  assert.deepEqual(etat.json.statuts, { idee: 'Idea to approve', valide: 'Approved', planifie: 'Scheduled', refuse: 'Rejected', publie: 'Published' });
});

test('Accept-Language: en-US,en;q=0.9 sans X-Calendy-Lang : anglais ; accept-language: * : français', async () => {
  const en = await api('GET', '/api/evenements/ev-absent', undefined, { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  assert.equal(en.json.error, 'Event not found.');
  const etoile = await api('GET', '/api/evenements/ev-absent', undefined, { headers: { 'Accept-Language': '*' } });
  assert.equal(etoile.json.error, 'Événement introuvable.');
  const interfaceFr = await api('GET', '/api/evenements/ev-absent', undefined, { headers: { 'Accept-Language': 'en-US,en;q=0.9', 'X-Calendy-Lang': 'fr' } });
  assert.equal(interfaceFr.json.error, 'Événement introuvable.');
});

test('historique : le libellé suit la langue de la personne qui lit, et reste enregistré en français', async () => {
  const p = (await api('POST', '/api/posts', { titre: 'Vente de gâteaux', datePublication: '2030-10-03', plateformes: ['Instagram'] }, { headers: EN_TETE })).json;
  assert.equal((await api('GET', '/api/historique', undefined, { headers: EN_TETE })).json.annuler.libelle, 'Created “Vente de gâteaux”');
  assert.equal((await api('GET', '/api/historique')).json.annuler.libelle, 'Création de « Vente de gâteaux »');

  await api('PUT', `/api/posts/${p.id}`, { statut: 'valide' }, { headers: EN_TETE });
  assert.equal((await api('GET', '/api/state', undefined, { headers: EN_TETE })).json.historique.annuler.libelle, 'Status of “Vente de gâteaux”: Approved');
  assert.equal((await api('GET', '/api/historique')).json.annuler.libelle, 'Statut de « Vente de gâteaux » : Validé');

  const annule = await api('POST', '/api/historique/annuler', {}, { headers: EN_TETE });
  assert.equal(annule.json.libelle, 'Status of “Vente de gâteaux”: Approved');
  assert.equal(annule.json.historique.retablir.libelle, 'Status of “Vente de gâteaux”: Approved');
  // Le fichier, partagé par tout le monde, garde le libellé français.
  const surDisque = JSON.parse(fs.readFileSync(path.join(dataDir, 'historique.json'), 'utf8'));
  assert.equal(surDisque.retablir[surDisque.retablir.length - 1].libelle, 'Statut de « Vente de gâteaux » : Validé');
  await api('POST', '/api/historique/retablir', {}, { headers: EN_TETE });

  const rien = await api('POST', '/api/historique/retablir', {}, { headers: EN_TETE });
  assert.deepEqual([rien.status, rien.json.error], [409, 'Nothing to redo.']);
  assert.equal((await api('POST', '/api/historique/retablir', {})).json.error, 'Rien à rétablir.');
});

test('export Excel : feuilles, en-têtes, jours, semaines, statuts et nom du fichier dans la langue demandée', async () => {
  const ev = (await api('POST', '/api/evenements', { nom: 'Semaine du goût', dateDebut: '2030-10-12', dateFin: '2030-10-18' })).json;
  await api('POST', '/api/posts', { titre: 'Atelier pâtisserie', datePublication: '2030-10-03', heure: '14:30', plateformes: ['Instagram'], statut: 'valide', eventId: ev.id });

  const lireClasseur = async (headers) => {
    const r = await api('GET', '/api/export.xlsx?du=2030-10-01&au=2030-10-31', undefined, { headers });
    assert.equal(r.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.buf);
    const ws = wb.worksheets[0];
    const entetes = ws.getRow(1).values.slice(1);
    const lignes = [];
    ws.eachRow((row, n) => { if (n > 1) lignes.push(Object.fromEntries(entetes.map((h, i) => [h, row.getCell(i + 1).value]))); });
    // La ligne du post de ce test (d'autres tests ont mis des posts validés en octobre 2030).
    const ligne = lignes.find((l) => (l.Title || l.Titre) === 'Atelier pâtisserie');
    assert.ok(ligne, 'post exporté');
    return { r, wb, ws, entetes, ligne };
  };

  const en = await lireClasseur(EN_TETE);
  assert.deepEqual(en.wb.worksheets.map((w) => w.name), ['Editorial calendar', 'Events']);
  for (const h of ['Publication date', 'Day', 'Time', 'Week', 'Network(s)', 'Workshop / Theme', 'Title', 'Description / caption', 'Image idea', 'Event', 'Event date', 'Post angle', 'Caution note', 'Status', 'Canva link']) {
    assert.ok(en.entetes.includes(h), `en-tête manquant : ${h}`);
  }
  assert.equal(en.ligne.Day, 'Thursday');
  assert.equal(en.ligne.Week, 'W1 - 1 to 6 Oct');
  assert.equal(en.ligne.Status, 'Approved');
  assert.equal(en.ligne['Event date'], '12 to 18 October 2030');
  assert.ok(en.ligne['Publication date'] instanceof Date, 'la date reste une vraie date Excel');
  assert.equal(en.ws.getColumn(1).numFmt, 'dd/mm/yyyy');
  assert.deepEqual(en.wb.worksheets[1].getRow(1).values.slice(1), ['Date(s)', 'Event', 'What to know', 'Link with the organization', 'Planned posts']);
  assert.match(en.r.headers.get('content-disposition'), /filename="Editorial_calendar_2030-10-01_2030-10-31_\d{4}-\d{2}-\d{2}\.xlsx"/);

  const fr = await lireClasseur({});
  assert.deepEqual(fr.wb.worksheets.map((w) => w.name), ['Calendrier éditorial', 'Événements']);
  assert.equal(fr.entetes[0], 'Date de publication');
  assert.equal(fr.ligne.Jour, 'Jeudi');
  assert.equal(fr.ligne.Semaine, 'S1 - 1 au 6 oct.');
  assert.equal(fr.ligne.Statut, 'Validé');
  assert.equal(fr.ligne["Date de l'événement"], 'du 12 au 18 octobre 2030');
  assert.match(fr.r.headers.get('content-disposition'), /filename="Calendrier_editorial_2030-10-01_2030-10-31_/);
});

test('page de connexion Kosmy Board : langue du navigateur (Accept-Language) et <html lang>', async () => {
  const en = await api('GET', '/auth/kosmy-board/login', undefined, { token: '', headers: { 'Accept-Language': 'en-GB,en;q=0.9,fr;q=0.5' } });
  assert.equal(en.status, 400);
  assert.match(en.text, /<html lang="en">/);
  assert.match(en.text, /<h1>Cannot sign in<\/h1>/);
  assert.match(en.text, /Sign-in with Kosmy Board is not set up in Calendy\./);
  assert.match(en.text, />Back to Calendy</);
  const fr = await api('GET', '/auth/kosmy-board/login', undefined, { token: '' });
  assert.match(fr.text, /<html lang="fr">/);
  assert.match(fr.text, /<h1>Connexion impossible<\/h1>/);
});

/* ---------------- agent IA ---------------- */

test('agent IA : consigne anglaise ajoutée, actions faites et historique en anglais ; rien ne change en français', async () => {
  await api('PUT', '/api/agent/reglages', { cles: { anthropic: 'sk-ant-test' } });
  const CONSIGNE = "The user's interface is in English: reply in English";

  reponses = [claude({ type: 'tool_use', id: 't1', name: 'creer_post', input: { titre: 'Bake sale', datePublication: '2030-10-03', plateformes: ['Instagram'] } }), claude({ type: 'text', text: 'Done!' })];
  const en = await api('POST', '/api/agent/message', { messages: [{ role: 'user', content: 'Create a bake sale post on 3 October 2030' }] }, { headers: EN_TETE });
  assert.equal(en.status, 200, en.text);
  assert.ok(requetes[0].body.system.includes(CONSIGNE), 'consigne anglaise ajoutée');
  assert.ok(requetes[0].body.system.startsWith('Tu es l\'assistant de Calendy'), 'les consignes restent en français');
  assert.deepEqual(en.json.actions, ['Post “Bake sale” created for 3 October 2030']);
  assert.equal(en.json.reponse, 'Done!');
  assert.equal((await api('GET', '/api/historique', undefined, { headers: EN_TETE })).json.annuler.libelle, 'Created “Bake sale”');

  requetes = [];
  reponses = [claude({ type: 'tool_use', id: 't2', name: 'creer_post', input: { titre: 'Vente', datePublication: '2030-10-03', plateformes: ['Instagram'] } }), claude({ type: 'text', text: 'Fait.' })];
  const fr = await api('POST', '/api/agent/message', { messages: [{ role: 'user', content: 'Crée un post' }] });
  assert.ok(!requetes[0].body.system.includes(CONSIGNE));
  assert.deepEqual(fr.json.actions, ['Post « Vente » créé pour le 2030-10-03']);

  // Les erreurs vues dans la discussion suivent aussi la langue.
  const vide = await api('POST', '/api/agent/message', { messages: [] }, { headers: EN_TETE });
  assert.deepEqual([vide.status, vide.json.error], [400, 'The last message must come from the user.']);
  const confirmation = await api('POST', '/api/agent/confirmer', { id: 'inconnue', accepter: true }, { headers: EN_TETE });
  assert.deepEqual([confirmation.status, confirmation.json.error], [410, 'This request has expired. Ask the agent again.']);
});

/* ---------------- tâches Mocky ---------------- */

test('tâche Mocky : son étape et son message restent dans la langue de qui l’a lancée, après la réponse', async () => {
  const { creerMocky } = require('../mocky.js');
  class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendy-i18n-mocky-'));
  const sauve = { url: process.env.MOCKY_URL, cle: process.env.MOCKY_API_KEY };
  delete process.env.MOCKY_URL;
  delete process.env.MOCKY_API_KEY;
  try {
    // Un faux Mocky qui met un instant à échouer : la fin de la tâche arrive bien après le retour de lancer().
    const client = () => ({
      base: 'http://mocky.test',
      outils: async () => [],
      outil: async () => { await new Promise((r) => setTimeout(r, 30)); return { status: 'failed', error: 'boom' }; },
    });
    const post = { id: 'po-1', titre: 'Atelier', datePublication: '2030-10-03', plateformes: ['Instagram'] };
    const m = creerMocky({ dataDir: dir, HttpError, client, lirePost: () => post, nomEvenement: () => '', appliquer: () => {}, nomStructure: () => '' });
    m.modifier({ url: 'http://mocky.test', cle: 'mocky_ak_test' });
    const fin = async (id) => {
      for (let i = 0; i < 100; i++) {
        const tache = m.lireTache(id);
        if (tache.etat !== 'en_cours') return tache;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('tâche jamais finie');
    };

    const lanceeEn = i18n.avecLangue('en', () => m.lancer('po-1', { visuel: 'meta' })).body;
    // Avec ce faux Mocky, la tâche avance jusqu'à son premier appel avant même que lancer() ne rende la main.
    assert.equal(lanceeEn.etape, 'New project');
    const finieEn = await fin(lanceeEn.id); // lue ici, hors de toute requête
    assert.equal(finieEn.etat, 'echec');
    assert.equal(finieEn.message, 'Mocky could not make the visual: boom');

    const lanceeFr = m.lancer('po-1', { visuel: 'meta' }).body;
    assert.equal(lanceeFr.etape, 'Nouveau projet');
    assert.equal((await fin(lanceeFr.id)).message, 'Mocky n’a pas pu faire le visuel : boom');

    assert.throws(() => i18n.avecLangue('en', () => m.lancer('po-1', { visuel: 'tiktok' })), { message: '“visuel” field: meta (Instagram + Facebook) or linkedin.' });
  } finally {
    if (sauve.url !== undefined) process.env.MOCKY_URL = sauve.url;
    if (sauve.cle !== undefined) process.env.MOCKY_API_KEY = sauve.cle;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
