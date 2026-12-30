// Loads the Apps Script file in Node and checks its pure logic. No network, no Google services.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../src/Code.gs'), 'utf8');
const gs = vm.createContext({ console });
vm.runInContext(code + '\n;this.RUN_HEADERS = RUN_HEADERS; this.SRC_HEADERS = SRC_HEADERS;', gs);
const plain = x => JSON.parse(JSON.stringify(x));

const cfg = { clientName: 'Acme', clientAliases: ['Acme Inc'], clientDomains: ['acme.com'], extractorOn: true };
const task = { q: 'best tools', stage: 'purchase', rep: 1, e: { def: { label: 'ChatGPT' } } };
const run = (res, brands, manual, err) =>
  gs.analyzeAnswer(task, res, brands, err || '', cfg, manual || [], 'Run test', { date: '2026-01-01', runNo: 1 });

test('spellings of one brand share a key', () => {
  assert.equal(gs.brandKey('Example AI'), gs.brandKey('Example.ai'));
  assert.equal(gs.brandKey('Example AI'), gs.brandKey('Example'));
  assert.notEqual(gs.brandKey('Example'), gs.brandKey('Sample'));
});

test('a competitor listed twice is counted once per answer', () => {
  const manual = [
    { name: 'Rival AI', aliases: ['Rival'], domains: ['rival.ai'] },
    { name: 'Rival.AI', aliases: ['Rival'], domains: ['rival.ai'] }
  ];
  const out = run({ shown: true, text: 'Try Rival AI or Acme.', sources: [] }, ['Rival'], manual);
  assert.equal(out.row[7], 'Rival');
  const all = gs.computeStats([out.row])['All engines'];
  assert.equal(all.compMent, 1);
  Object.values(all.brands).forEach(b => assert.ok(b.m <= all.shown));
});

test('client mention, citation and position are recorded', () => {
  const out = run({ shown: true, text: 'Rival is popular. Acme is also good.',
    sources: [{ link: 'https://www.acme.com/x', title: 'Acme' }, { link: 'https://rival.com', title: 'Rival' }] }, ['Rival', 'Acme']);
  assert.equal(out.row.length, gs.RUN_HEADERS.length);
  assert.equal(out.src[0].length, gs.SRC_HEADERS.length);
  assert.deepEqual(plain(out.row.slice(3, 9)), ['yes', '1 - client present', 'yes', 'yes', 'Rival', 'rival.com']);
  assert.equal(out.row[15], 'Rival > Acme');
  assert.equal(out.row[16], 2);
  assert.deepEqual(plain(out.src.map(s => s[6])), ['Client', 'Competitor site']);
});

test('an answer without the client is marked absent', () => {
  const out = run({ shown: true, text: 'Rival is the one to pick.', sources: [] }, ['Rival']);
  assert.equal(out.row[4], '2 - client absent');
});

test('part of a longer word is not a mention', () => {
  assert.equal(gs.isMentioned('Acmeology is a word', ['Acme']), false);
  assert.equal(gs.isMentioned('I like ACME.', ['Acme']), true);
});

test('errors are left out of the statistics', () => {
  const out = run(null, null, [], 'HTTP 500');
  assert.equal(out.row.length, gs.RUN_HEADERS.length);
  assert.deepEqual(plain(gs.computeStats([out.row])), {});
});

test('Google AI Overview links claims to sources', () => {
  const r = gs.parseAIO({ text_blocks: [{ snippet: 'Acme is good.', reference_indexes: [0] }],
    references: [{ index: 0, link: 'https://acme.com', title: 'Acme' }] });
  assert.equal(r.text, 'Acme is good.');
  assert.equal(r.sources[0].usedFor, 'Acme is good.');
});

test('brand and query lists are read from AI replies', () => {
  assert.deepEqual(plain(gs.parseBrandList('Sure: ["A","B"]')), ['A', 'B']);
  assert.equal(gs.parseBrandList('no list'), null);
  assert.equal(gs.parseQueryList('[{"stage":"Purchase","query":"best x"},{"stage":"other","query":"y"}]').length, 1);
});

// A fake key, and a fetch that fails the way Google does: with the full address in the message.
const KEY = 'fake+key/123';
const failing = new Error('Address unavailable: https://serpapi.com/search.json?engine=google&api_key=' + encodeURIComponent(KEY) + '&gl=us');
const askOnce = (fetchAll, fetch, engine) => {
  gs.UrlFetchApp = { fetchAll, fetch };
  gs.Utilities = { sleep() {} };
  const def = engine || { build: () => ({ url: 'https://serpapi.com/' }), parse: () => { throw failing; } };
  return gs.fetchAnswers([{ q: 'x', e: { def, key: KEY, model: '' } }], {})[0].err;
};
const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
const hidden = err => {
  assert.ok(err.includes('[key hidden]'), err);
  assert.ok(!err.includes(KEY) && !err.includes(encodeURIComponent(KEY)) && !err.includes('123'), err);
};

test('a failed request never puts the key in the Error column', () => {
  hidden(askOnce(() => { throw failing; }, () => { throw failing; }));
});

test('a failure while reading the answer hides the key too', () => {
  hidden(askOnce(() => [reply(200, {})], null));
});

test('a key repeated in an API error is hidden, even past the cut-off', () => {
  hidden(gs.safeError(new Error('Bad key ' + KEY), KEY));
  const long = gs.safeError(new Error('x'.repeat(195) + KEY), KEY);
  assert.ok(!long.includes('fake'), long);
});

test('ordinary errors stay readable', () => {
  assert.equal(gs.safeError(new Error('HTTP 500'), KEY), 'HTTP 500');
  assert.equal(gs.safeError(new Error('No queries found on the Queries tab.')), 'No queries found on the Queries tab.');
});

test('Perplexity answers are read from the Agent API format', () => {
  const res = plain(gs.parsePerplexity({ output: [
    { type: 'search_results', results: [
      { id: 1, url: 'https://acme.com/a', title: 'Acme', snippet: 'About Acme' },
      { id: 2, url: 'https://rival.com/b', title: 'Rival' }] },
    { type: 'message', content: [{ type: 'output_text', text: 'Acme is popular [1]. Rival is newer [2].' }] }
  ] }));
  assert.equal(res.shown, true);
  assert.deepEqual(res.sources.map(s => s.link), ['https://acme.com/a', 'https://rival.com/b']);
  assert.equal(res.sources[0].usedFor, 'Acme is popular [1].');
  assert.throws(() => gs.parsePerplexity({ error: { message: 'bad key' } }), /bad key/);
});

test('a sheet that still says sonar-pro uses the fast effort level', () => {
  const engine = vm.runInContext("ENGINES.find(e => e.label === 'Perplexity')", gs);
  const body = model => JSON.parse(engine.build('best tools', {}, 'key', model).payload);
  assert.deepEqual(body('sonar-pro'), { effort: 'fast', input: 'best tools' });
  assert.equal(body('low').effort, 'low');
});
