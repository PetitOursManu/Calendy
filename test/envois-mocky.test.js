'use strict';
/** Exports envoyés par Mocky : les clés d'envoi, ce qu'elles ouvrent et ce qu'elles n'ouvrent pas. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOKEN = 'jeton-envois-test-0123456789';
const PORT = 4700 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
// Un PNG d'un pixel.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let child;
let dataDir;
let CLE;

async function demarrer() {
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, CALENDY_TOKEN: TOKEN, CALENDY_NO_SEED: '1', CALENDY_PUBLIC_URL: 'https://calendy.test/' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => String(d).includes('prêt') && resolve());
    child.on('exit', (code) => reject(new Error(`serveur arrêté (code ${code})`)));
    setTimeout(() => reject(new Error('démarrage trop long')), 30000).unref();
  });
}

async function arreter() {
  child.removeAllListeners('exit');
  const fini = new Promise((r) => child.once('exit', r));
  child.kill();
  await fini;
}

async function api(method, url, body, token = TOKEN) {
  const image = Buffer.isBuffer(body);
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': image ? 'image/png' : 'application/json' }) },
    body: body === undefined ? undefined : image ? body : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
const mocky = (method, url, body) => api(method, url, body, CLE);
const POST = { titre: 'Portes ouvertes', datePublication: '2027-03-10', heure: '', plateformes: ['Instagram', 'LinkedIn'], imageIdee: '', statut: 'idee' };

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendy-envois-'));
  await demarrer();
  const r = await api('POST', '/api/mocky/envois', { nom: '  Mocky   de l’atelier ' });
  assert.equal(r.status, 201);
  CLE = r.json.cle;
});

after(async () => {
  await arreter();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('une clé est montrée une seule fois, et seule son empreinte est gardée', async () => {
  assert.match(CLE, /^calendy_mk_[\w-]{43}$/);
  const r = await api('GET', '/api/mocky/envois');
  assert.equal(r.status, 200);
  assert.equal(r.json.adresse, 'https://calendy.test');
  assert.equal(r.json.cles[0].nom, 'Mocky de l’atelier');
  assert.deepEqual(Object.keys(r.json.cles[0]).sort(), ['creeLe', 'dernierEnvoi', 'envois', 'id', 'nom']);
  assert.ok(!fs.readFileSync(path.join(dataDir, 'envois-mocky.json'), 'utf8').includes(CLE));
  assert.equal((await api('POST', '/api/mocky/envois', { nom: ' ' })).status, 400);
});

test('le test de connexion de Mocky passe avec la clé, pas avec une fausse', async () => {
  const essai = '/api/posts?du=1900-01-01&au=1900-01-01';
  assert.deepEqual(await mocky('GET', essai), { status: 200, json: [] });
  assert.equal((await api('GET', essai, undefined, `${CLE}x`)).status, 401);
  assert.equal((await api('GET', essai, undefined, 'calendy_mk_')).status, 401);
});

test('un export arrive comme idée à valider, avec ses images, et s’annule d’un coup', async () => {
  const r = await mocky('POST', '/api/posts', { ...POST, statut: 'publie', vigilance: 'non', archive: { theme: 'x' }, id: 'po-pirate' });
  assert.equal(r.status, 201);
  const { id } = r.json;
  assert.match(id, /^po-[0-9a-f]{8}$/);
  // Les appels que fait Mocky : la première page remplace le visuel, les suivantes s'ajoutent.
  for (const slot of ['meta', 'linkedin']) {
    assert.equal((await mocky('PUT', `/api/posts/${id}/photo/${slot}`, PNG)).status, 200);
    assert.equal((await mocky('POST', `/api/posts/${id}/photo/${slot}`, PNG)).status, 201);
  }
  const { json: post } = await api('GET', `/api/posts/${id}`);
  assert.equal(post.statut, 'idee');
  assert.equal(post.vigilance, '');
  assert.equal(post.archive, undefined);
  assert.equal(post.envoiMocky.nom, 'Mocky de l’atelier');
  assert.equal(post.photos.meta.length, 2);
  assert.equal(post.photos.linkedin.length, 2);

  const h = await api('GET', '/api/historique');
  assert.equal(h.json.annuler.libelle, 'Envoi de Mocky (« Portes ouvertes »)');
  await api('POST', '/api/historique/annuler', {});
  assert.equal((await api('GET', `/api/posts/${id}`)).status, 404);
  await api('POST', '/api/historique/retablir', {});
  assert.equal((await api('GET', `/api/posts/${id}`)).json.photos.linkedin.length, 2);

  const { json: { cles } } = await api('GET', '/api/mocky/envois');
  assert.equal(cles[0].envois, 1);
  assert.ok(cles[0].dernierEnvoi);
});

test('un nouvel envoi retrouve le post, ne change que sa date et ses images, et garde le texte écrit dans Calendy', async () => {
  const trouve = await mocky('GET', `/api/posts?du=2027-03-10&au=2027-03-10&q=${encodeURIComponent('Portes ouvertes')}`);
  assert.equal(trouve.json.length, 1);
  const { id } = trouve.json[0];
  await api('PUT', `/api/posts/${id}`, { description: 'Écrit dans Calendy', statut: 'valide' });
  const vu = await mocky('GET', `/api/posts/${id}`);
  assert.equal(vu.json.id, id);
  assert.equal(vu.json.description, undefined, 'le texte du calendrier ne sort pas');
  const maj = await mocky('PUT', `/api/posts/${id}`, { datePublication: '2027-03-12', heure: '09:30', description: 'Écrasé', statut: 'publie' });
  assert.equal(maj.status, 200);
  const { json: post } = await api('GET', `/api/posts/${id}`);
  assert.deepEqual([post.datePublication, post.heure, post.description, post.statut], ['2027-03-12', '09:30', 'Écrit dans Calendy', 'valide']);
  assert.equal((await mocky('PUT', `/api/posts/${id}/photo/meta`, PNG)).status, 200);
  assert.equal((await api('GET', `/api/posts/${id}`)).json.photos.meta.length, 1);
});

test('la clé ne voit pas et ne touche pas ce qui ne vient pas de Mocky', async () => {
  const { json: prive } = await api('POST', '/api/posts', { ...POST, titre: 'Post privé' });
  assert.ok(!(await mocky('GET', '/api/posts')).json.some((p) => p.id === prive.id));
  assert.equal((await mocky('GET', `/api/posts/${prive.id}`)).status, 404);
  assert.equal((await mocky('PUT', `/api/posts/${prive.id}`, { datePublication: '2027-01-01' })).status, 404);
  assert.equal((await mocky('PUT', `/api/posts/${prive.id}/photo/meta`, PNG)).status, 404);

  const { id } = (await mocky('GET', '/api/posts')).json[0];
  const interdits = [
    ['GET', '/api/state'], ['GET', '/api/evenements'], ['GET', '/api/reglages'], ['GET', '/api/session'], ['GET', '/api/export.xlsx'],
    ['GET', '/api/mocky/envois'], ['POST', '/api/mocky/envois', { nom: 'x' }], ['GET', '/api/mocky/reglages'], ['GET', '/api/agent/reglages'],
    ['POST', '/api/agent/message', {}], ['POST', '/api/historique/annuler', {}], ['POST', '/api/posts/statut', { ids: [id], statut: 'publie' }],
    ['POST', '/api/posts/archiver', { ids: [id] }], ['DELETE', `/api/posts/${id}`], ['DELETE', `/api/posts/${id}/photo/meta`], ['GET', `/api/posts/${id}/photo/meta`],
  ];
  for (const [methode, url, corps] of interdits) assert.equal((await mocky(methode, url, corps)).status, 403, `${methode} ${url}`);
});

test('une copie d’un post envoyé par Mocky n’est plus un envoi de Mocky', async () => {
  const { id } = (await mocky('GET', '/api/posts')).json[0];
  const { json } = await api('POST', `/api/posts/${id}/cloner`, { dates: ['2027-05-01'] });
  assert.equal(json.clones[0].envoiMocky, undefined);
});

test('ce qui est mal formé est refusé proprement', async () => {
  assert.equal((await mocky('POST', '/api/posts', { ...POST, plateformes: ['TikTok'] })).status, 400);
  assert.equal((await mocky('POST', '/api/posts', { ...POST, datePublication: '10/03/2027' })).status, 400);
  const { id } = (await mocky('GET', '/api/posts')).json[0];
  assert.equal((await mocky('PUT', `/api/posts/${id}/photo/meta`, Buffer.from('pas une image'))).status, 400);
  const res = await fetch(`${BASE}/api/posts`, { headers: { Authorization: `Bearer ${CLE}`, Origin: 'https://ailleurs.test' } });
  assert.equal(res.status, 403);
});

test('la clé survit à un redémarrage, et une clé retirée ne marche plus', async () => {
  await arreter();
  await demarrer();
  assert.equal((await mocky('GET', '/api/posts')).status, 200);
  const { json } = await api('GET', '/api/mocky/envois');
  assert.equal((await api('DELETE', `/api/mocky/envois/${json.cles[0].id}`)).status, 200);
  assert.equal((await mocky('GET', '/api/posts')).status, 401);
  assert.equal((await api('DELETE', `/api/mocky/envois/${json.cles[0].id}`)).status, 404);
});
