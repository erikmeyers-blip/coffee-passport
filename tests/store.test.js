// Saving to the sheet (js/store.js), with a fake backend: no network, no real accounts.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const STORE = path.join(__dirname, '..', 'js', 'store.js');
const tick = () => new Promise(r => setImmediate(r));

// Loads store.js signed in as a test account. Each backend call waits until the
// test answers it, so a test can make changes while a sync is half done.
function setup() {
  const mem = {};
  global.localStorage = {
    getItem: k => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
    removeItem: k => { delete mem[k]; }
  };
  mem.cp_v1_token = JSON.stringify({ id: 'test-token', exp: Date.now() / 1000 + 3600, email: 'tester@example.com', name: 'Tester' });
  const calls = [];
  global.fetch = (url, opts) => new Promise(resolve => {
    calls.push({ body: JSON.parse(opts.body), answer: body => resolve({ json: async () => body }) });
  });
  global.window = { CP_CONFIG: { BACKEND_URL: 'https://backend.test', GOOGLE_CLIENT_ID: 'client.test' }, addEventListener() {} };
  delete require.cache[STORE];
  require(STORE);
  return { S: global.window.CP_STORE, calls };
}

const sheet = ratings => ({ shops: [{ name: 'Shop A' }], menus: [], ratings, visits: [], home: null });

test('a favorite picked while the sheet is loading stays on screen and gets saved', async () => {
  const { S, calls } = setup();
  S.setRating('Shop A', 4);
  await tick();
  assert.equal(calls[0].body.action, 'setRating');
  calls[0].answer({ ok: true });
  await tick();
  assert.equal(calls[1].body.action, 'data');

  S.setFavorite('Shop A', 'Oat latte'); // second quick change, mid-sync
  calls[1].answer(sheet({ 'Shop A': { cups: 4 } })); // sheet doesn't have the favorite yet
  await tick();
  assert.equal(S.data.ratings['Shop A'].fav, 'Oat latte', 'favorite should not vanish');
  assert.equal(S.data.ratings['Shop A'].cups, 4);

  await tick();
  const fav = calls.find(c => c.body.action === 'setFavorite');
  assert.ok(fav, 'favorite should be sent to the sheet');
  assert.equal(fav.body.drink, 'Oat latte');
  fav.answer({ ok: true });
  await tick();
  calls[calls.length - 1].answer(sheet({ 'Shop A': { cups: 4, fav: 'Oat latte' } }));
  await tick();
  assert.equal(S.status, 'saved');
  assert.equal(S.queued, 0);
});

test('a visit logged while the sheet is loading is not counted twice', async () => {
  const { S, calls } = setup();
  S.setRating('Shop A', 3);
  await tick(); calls[0].answer({ ok: true }); await tick();
  S.logVisit({ shop: 'Shop A', date: '2026-12-18', time: '08:00' });
  calls[1].answer(sheet({ 'Shop A': { cups: 3 } }));
  await tick();
  assert.equal(S.data.visits.length, 1);
  await tick();
  calls.find(c => c.body.action === 'logVisit').answer({ ok: true });
  await tick();
  const withVisit = sheet({ 'Shop A': { cups: 3 } });
  withVisit.visits = [{ shop: 'Shop A', date: '2026-12-18', time: '08:00' }];
  calls[calls.length - 1].answer(withVisit);
  await tick();
  assert.equal(S.data.visits.length, 1);
  assert.equal(S.status, 'saved');
});

test('when offline, changes wait in the queue and stay on screen', async () => {
  const { S, calls } = setup();
  S.setRating('Shop A', 5);
  await tick();
  calls[0].answer({ error: 'network' });
  await tick();
  assert.equal(S.status, 'offline');
  assert.equal(S.queued, 1);
  assert.equal(S.data.ratings['Shop A'].cups, 5);
  assert.equal(calls.length, 1, 'no retry loop while offline');
});
