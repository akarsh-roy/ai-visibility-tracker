/** @OnlyCurrentDoc */
/**
 * AI Visibility Tracker v3 (Google Sheets + Apps Script)
 * INPUT: the Config tab + your list of queries. Competitors are discovered automatically
 * from the AI answers themselves (brands named + sites cited).
 * Engines: Google AI Overview (SerpApi), ChatGPT, Gemini, Perplexity, Claude.
 * OUTPUT per run: a new "Run ..." tab (answer text, brands, cited sources and what the answer
 * used them for), a "Sources" tab (one row per cited page), "Gap analysis" (queries where the
 * client was absent), plus History, Brand history and Discovered competitors.
 */

const SHEET = { CONFIG: 'Config', COMP: 'Competitors', Q: 'Queries', HIST: 'History', BRAND: 'Brand history',
  SRC: 'Sources', GAP: 'Gap analysis', DISC: 'Discovered competitors', SUM: 'Summary' };
const RUN_PREFIX = 'Run ';
const RUN_HEADERS = ['Query', 'Engine', 'Repeat', 'Answer shown', 'Case', 'Client mentioned', 'Client cited',
  'Competitors mentioned (auto)', 'Competitor sites cited', 'Error', 'AI answer',
  'Sources & what the answer used them for', 'Date', 'Run #', 'Stage', 'Order of first mention',
  'Client position (1 = first named)'];
const SRC_HEADERS = ['Run tab', 'Query', 'Engine', 'Repeat', 'Source #', 'Domain', 'Type', 'Title', 'URL',
  'Page snippet', 'What the answer said using it'];
const TIME_BUDGET_MS = 4.5 * 60 * 1000;
const CHUNK = 5;
const EXCLUDED_DOMAINS = ['wikipedia.org', 'youtube.com', 'reddit.com', 'quora.com', 'facebook.com',
  'instagram.com', 'linkedin.com', 'pinterest.com', 'twitter.com', 'x.com', 'medium.com',
  'amazon.com', 'google.com', 'tiktok.com', 'g2.com', 'capterra.com', 'trustradius.com', 'trustpilot.com',
  'softwareadvice.com', 'forbes.com', 'techcrunch.com'];

/* ======================= ENGINES ======================= */

const ENGINES = [
  {
    label: 'Google AI Overview', key: 'SERPAPI_KEY', model: '', repeatable: false,
    build: (q, cfg, key) => ({
      url: 'https://serpapi.com/search.json?' + qs({ engine: 'google', q: q, gl: cfg.country, hl: cfg.lang,
        api_key: key, no_cache: 'true' }),
      method: 'get', muteHttpExceptions: true
    }),
    parse: (data, cfg, key) => {
      if (data.error) {
        if (/hasn't returned any results/i.test(data.error)) return { shown: false, text: '', sources: [] };
        throw new Error(data.error);
      }
      let ao = data.ai_overview;
      if (!ao) return { shown: false, text: '', sources: [] };
      if (ao.page_token && !ao.text_blocks) {
        const r = UrlFetchApp.fetch('https://serpapi.com/search.json?' + qs({ engine: 'google_ai_overview',
          page_token: ao.page_token, api_key: key, no_cache: 'true' }), { muteHttpExceptions: true });
        ao = (JSON.parse(r.getContentText()).ai_overview) || null;
        if (!ao) return { shown: false, text: '', sources: [] };
      }
      return parseAIO(ao);
    }
  },
  {
    label: 'ChatGPT', key: 'OPENAI_API_KEY', model: 'gpt-5.5', repeatable: true,
    build: (q, cfg, key, model) => ({
      url: 'https://api.openai.com/v1/responses', method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
      payload: JSON.stringify({ model: model, input: q,
        tools: [{ type: 'web_search', user_location: { type: 'approximate', country: cfg.country.toUpperCase() } }] })
    }),
    parse: data => parseOpenAI(data)
  },
  {
    label: 'Gemini', key: 'GEMINI_API_KEY', model: 'gemini-3.5-flash', repeatable: true,
    build: (q, cfg, key, model) => ({
      url: 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
      method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key },
      muteHttpExceptions: true,
      payload: JSON.stringify({ contents: [{ parts: [{ text: q }] }], tools: [{ google_search: {} }] })
    }),
    parse: data => parseGemini(data)
  },
  {
    label: 'Perplexity', key: 'PERPLEXITY_API_KEY', model: 'fast', repeatable: true, // an effort level, not a model name
    build: (q, cfg, key, model) => ({
      url: 'https://api.perplexity.ai/v1/agent', method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
      payload: JSON.stringify({ effort: /^sonar/.test(model) ? 'fast' : model, input: q }) // older sheets still say sonar-pro
    }),
    parse: data => parsePerplexity(data)
  },
  {
    label: 'Claude', key: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5', repeatable: true,
    build: (q, cfg, key, model) => ({
      url: 'https://api.anthropic.com/v1/messages', method: 'post', contentType: 'application/json',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, muteHttpExceptions: true,
      payload: JSON.stringify({ model: model, max_tokens: 1500,
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
        messages: [{ role: 'user', content: q }] })
    }),
    parse: data => parseClaude(data)
  }
];

/** Plain (no web search) requests used only to pull brand names out of an answer. */
const EXTRACT = {
  'ChatGPT': (prompt, key, model) => ({ url: 'https://api.openai.com/v1/responses', method: 'post',
    contentType: 'application/json', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true,
    payload: JSON.stringify({ model: model, input: prompt }) }),
  'Gemini': (prompt, key, model) => ({
    url: 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
    method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
    payload: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) }),
  'Claude': (prompt, key, model, maxTokens) => ({ url: 'https://api.anthropic.com/v1/messages', method: 'post',
    contentType: 'application/json', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    muteHttpExceptions: true,
    payload: JSON.stringify({ model: model, max_tokens: maxTokens || 600, messages: [{ role: 'user', content: prompt }] }) })
};
const EXTRACT_PARSE = { 'ChatGPT': parseOpenAI, 'Gemini': parseGemini, 'Claude': parseClaude };

function qs(o) {
  return Object.keys(o).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(o[k])).join('&');
}

/* ---------- response parsers (pure) ---------- */
/* Every source = {link, title, snippet (page excerpt if given), usedFor (what the answer said using it)} */

function collectText(node, out) {
  out = out || [];
  const skip = { link: 1, thumbnail: 1, serpapi_link: 1, page_token: 1, video: 1, image: 1 };
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) node.forEach(n => collectText(n, out));
  else if (node && typeof node === 'object') {
    Object.keys(node).forEach(k => { if (!skip[k]) collectText(node[k], out); });
  }
  return out;
}

function dedupeSources(list) {
  const map = {}, out = [];
  list.forEach(s => {
    const k = s.link || s.title;
    if (!k) return;
    if (map[k]) {
      if (s.usedFor && map[k].usedFor.indexOf(s.usedFor) < 0) map[k].usedFor += ' ' + s.usedFor;
      if (!map[k].snippet) map[k].snippet = s.snippet;
    } else { map[k] = { link: s.link || '', title: s.title || '', snippet: s.snippet || '', usedFor: s.usedFor || '' }; out.push(map[k]); }
  });
  return out;
}

function parseAIO(ao) {
  const used = {};
  (function walk(n) {
    if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === 'object') {
      if (typeof n.snippet === 'string' && Array.isArray(n.reference_indexes)) {
        n.reference_indexes.forEach(i => { (used[i] = used[i] || []).push(n.snippet); });
      }
      Object.keys(n).forEach(k => { if (n[k] && typeof n[k] === 'object') walk(n[k]); });
    }
  })(ao.text_blocks || []);
  const sources = (ao.references || []).map((r, i) => ({
    link: r.link || '', title: r.title || r.source || '', snippet: r.snippet || '',
    usedFor: (used[typeof r.index === 'number' ? r.index : i] || []).join(' ') }));
  return { shown: true, text: collectText(ao.text_blocks || []).join(' \n '), sources: dedupeSources(sources) };
}

function parseOpenAI(data) {
  if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
  const texts = [], sources = [];
  (data.output || []).forEach(item => {
    if (item.type !== 'message') return;
    (item.content || []).forEach(c => {
      if (c.type !== 'output_text') return;
      const t = c.text || '';
      texts.push(t);
      (c.annotations || []).forEach(a => {
        if (a.type === 'url_citation') {
          sources.push({ link: a.url || '', title: a.title || '', snippet: '',
            usedFor: t.slice(Math.max(0, a.start_index - 250), a.start_index).trim() });
        }
      });
    });
  });
  const text = texts.join('\n');
  return { shown: !!text, text: text, sources: dedupeSources(sources) };
}

function parseGemini(data) {
  if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
  const cand = (data.candidates || [])[0] || {};
  const text = ((cand.content || {}).parts || []).map(p => p.text || '').join('\n');
  const gm = cand.groundingMetadata || {};
  const chunks = gm.groundingChunks || [];
  const used = {};
  (gm.groundingSupports || []).forEach(sp => (sp.groundingChunkIndices || []).forEach(i => {
    (used[i] = used[i] || []).push(((sp.segment || {}).text) || '');
  }));
  // Gemini's "uri" is a Google redirect link; "title" is the site's domain. We keep both.
  const sources = [];
  chunks.forEach((c, i) => {
    if (c.web) sources.push({ link: c.web.uri || '', title: c.web.title || '', snippet: '', usedFor: (used[i] || []).join(' ') });
  });
  return { shown: !!text, text: text, sources: dedupeSources(sources) };
}

function parsePerplexity(data) {
  if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
  const texts = [], found = [];
  (data.output || []).forEach(item => {
    if (item.type === 'message') {
      (item.content || []).forEach(c => { if (c.type === 'output_text') texts.push(c.text || ''); });
    } else if (item.type === 'search_results') {
      (item.results || []).forEach(r => { if (r.url) found.push(r); });
    }
  });
  const text = texts.join('\n');
  const sentences = text.split(/\n+/).reduce((a, l) => a.concat(l.split(/(?<=[.!?])\s+/)), []);
  const sources = found.map(r => ({ link: r.url, title: r.title || '', snippet: r.snippet || '',
    usedFor: sentences.filter(x => x.indexOf('[' + r.id + ']') >= 0).join(' ').trim() }));
  return { shown: !!text, text: text, sources: dedupeSources(sources) };
}

function parseClaude(data) {
  if (data.type === 'error' || data.error) throw new Error((data.error || {}).message || 'Claude API error');
  const texts = [], cited = [], retrieved = [];
  (data.content || []).forEach(b => {
    if (b.type === 'text') {
      texts.push(b.text || '');
      (b.citations || []).forEach(c => {
        if (c.url) cited.push({ link: c.url, title: c.title || '', snippet: c.cited_text || '', usedFor: b.text || '' });
      });
    } else if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      b.content.forEach(r => { if (r.url) retrieved.push({ link: r.url, title: r.title || '', snippet: '', usedFor: '' }); });
    }
  });
  const text = texts.join('\n');
  return { shown: !!text, text: text, sources: dedupeSources(cited.length ? cited : retrieved) };
}

/* ---------- matching & brand keys (pure) ---------- */

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function isMentioned(text, names) {
  return names.some(n => n && new RegExp('(?<![\\p{L}\\p{N}])' + escapeRegExp(n) + '(?![\\p{L}\\p{N}])', 'iu').test(text));
}

function hostOf(url) {
  const m = String(url || '').toLowerCase().match(/^(?:https?:\/\/)?([^\/?#:]+)/);
  return m ? m[1].replace(/^www\./, '') : '';
}

function hostMatches(url, domain) {
  const h = hostOf(url), d = String(domain).toLowerCase().replace(/^www\./, '');
  return !!d && (h === d || h.endsWith('.' + d));
}

/** Real site of a source. Gemini links are Google redirects, so use its title when that is a domain. */
function sourceDomain(s) {
  const h = hostOf(s.link);
  const t = String(s.title || '').trim();
  if ((!h || /vertexaisearch|grounding-api-redirect/.test(String(s.link))) && /^[\w.-]+\.[a-z]{2,}$/i.test(t)) return hostOf(t);
  return h;
}

/** Normalised brand key: "Peec AI", "peec.ai", "Peec" -> "peec". "Athena HQ" / "AthenaHQ" -> "athena". */
function brandKey(name) {
  let k = String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const suffixes = ['software', 'inc', 'hq', 'ai', 'io', 'com', 'app'];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < suffixes.length; i++) {
      const s = suffixes[i];
      if (k.length - s.length >= 3 && k.endsWith(s)) { k = k.slice(0, -s.length); break; }
    }
  }
  return k;
}

function domainKey(host) {
  const p = String(host || '').split('.');
  if (p.length < 2) return brandKey(host);
  const second = ['co', 'com', 'org', 'net', 'gov', 'ac'];
  const label = (p.length >= 3 && second.indexOf(p[p.length - 2]) >= 0 && p[p.length - 1].length === 2)
    ? p[p.length - 3] : p[p.length - 2];
  return brandKey(label);
}

function isExcludedDomain(host) { return EXCLUDED_DOMAINS.some(d => hostMatches('https://' + host, d)); }

function splitSemi(v) { return String(v || '').split(';').map(s => s.trim()).filter(Boolean); }
function safeDiv(a, b) { return b ? a / b : 0; }
/** Error text that is safe to show in a shared sheet: API keys are removed before it is shortened. */
function safeError(e, key) {
  let s = String((e && e.message) || e);
  if (key) [key, encodeURIComponent(key)].forEach(k => { s = s.split(k).join('[key hidden]'); });
  return s.replace(/((?:api_?)?key=)[^&\s"']+/gi, '$1[key hidden]').slice(0, 200);
}
function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/* ---------- per-answer analysis (pure) ---------- */

function firstIndex(text, names) {
  let best = -1;
  names.forEach(n => {
    if (!n) return;
    const m = new RegExp('(?<![\\p{L}\\p{N}])' + escapeRegExp(n) + '(?![\\p{L}\\p{N}])', 'iu').exec(text);
    if (m && (best < 0 || m.index < best)) best = m.index;
  });
  return best;
}

/** Order in which brands first appear in the answer text, and the client's position (1 = named first). */
function mentionOrder(text, clientLabel, clientNames, brands) {
  const items = [];
  const ci = firstIndex(text, clientNames);
  if (ci >= 0) items.push({ n: clientLabel, i: ci, client: true });
  brands.forEach(b => {
    const i = firstIndex(text, [b, b.replace(/\s+(ai|hq|inc|io|app)$/i, '')]);
    if (i >= 0) items.push({ n: b, i: i });
  });
  items.sort((x, y) => x.i - y.i);
  const pos = items.map(x => !!x.client).indexOf(true) + 1;
  return { order: items.map(x => x.n).join(' > '), position: pos || '' };
}

/**
 * res: {shown,text,sources}; brandsRaw: array of brand names (null = extractor unavailable)
 * cfg: {clientName, clientAliases, clientDomains, extractorOn}; manual: optional competitor list
 * meta: {date, runNo}. Returns {row, src[]}; row follows RUN_HEADERS.
 */
function analyzeAnswer(task, res, brandsRaw, err, cfg, manual, tab, meta) {
  meta = meta || {};
  const tail = [meta.date || '', meta.runNo || '', task.stage || ''];
  const base = [task.q, task.e.def.label, task.rep, '', '', '', '', '', '', err || '', '', ''];
  if (err) { base[4] = 'error'; return { row: base.concat(tail, ['', '']), src: [] }; }
  if (!res.shown) { base[3] = 'no'; base[4] = 'no answer'; return { row: base.concat(tail, ['', '']), src: [] }; }

  const clientNames = [cfg.clientName].concat(cfg.clientAliases);
  const clientKeys = {}; clientNames.forEach(n => { clientKeys[brandKey(n)] = 1; });
  const clientMentioned = isMentioned(res.text, clientNames);
  const info = (res.sources || []).map(s => {
    const domain = sourceDomain(s);
    return { s: s, domain: domain, isClient: cfg.clientDomains.some(d => hostMatches('https://' + domain, d)) };
  });
  const clientCited = info.some(x => x.isClient);

  const brands = [], seen = {};
  const addBrand = n => {
    const k = brandKey(n);
    if (!k || clientKeys[k] || seen[k]) return;
    seen[k] = n; brands.push(n);
  };
  const useDomains = !cfg.extractorOn || brandsRaw === null;
  if (!useDomains) (brandsRaw || []).forEach(addBrand);
  (manual || []).forEach(m => { if (isMentioned(res.text, [m.name].concat(m.aliases))) addBrand(m.name); });
  if (useDomains) {
    info.forEach(x => { if (x.domain && !x.isClient && !isExcludedDomain(x.domain)) addBrand(x.domain); });
  }

  const manualDomains = (manual || []).reduce((a, m) => a.concat(m.domains), []);
  const sites = {};
  const src = info.map((x, i) => {
    let type = 'Other (publisher/media)';
    if (x.isClient) type = 'Client';
    else if (seen[domainKey(x.domain)] || manualDomains.some(d => hostMatches('https://' + x.domain, d))) type = 'Competitor site';
    if (type === 'Competitor site') sites[x.domain] = 1;
    return { x: x, type: type, i: i };
  });
  const lines = src.slice(0, 8).map(o => (o.type === 'Competitor site' ? '★ ' : o.type === 'Client' ? '● ' : '') + o.x.domain
    + (o.x.s.title ? ' - ' + clip(o.x.s.title, 90) : '')
    + (o.x.s.usedFor ? '\n    answer said: ' + clip(o.x.s.usedFor, 240) : ''));
  const ord = mentionOrder(res.text, cfg.clientName, clientNames, brands);

  const row = [task.q, task.e.def.label, task.rep, 'yes',
    (clientMentioned || clientCited) ? '1 - client present' : '2 - client absent',
    clientMentioned ? 'yes' : 'no', clientCited ? 'yes' : 'no',
    brands.join('; '), Object.keys(sites).join('; '), '', clip(res.text, 20000), lines.join('\n')]
    .concat(tail, [ord.order, ord.position]);
  const srcRows = src.map(o => [tab, task.q, task.e.def.label, task.rep, o.i + 1, o.x.domain, o.type,
    clip(o.x.s.title, 200), o.x.s.link, clip(o.x.s.snippet, 500), clip(o.x.s.usedFor, 500)]);
  return { row: row, src: srcRows };
}

/* ---------- statistics (pure) ---------- */

function computeStats(rows) {
  const by = {};
  const add = (key, r) => {
    const o = by[key] || (by[key] = { total: 0, shown: 0, ment: 0, cite: 0, present: 0, compMent: 0, compCite: 0, brands: {} });
    o.total++;
    if (r[3] !== 'yes') return;
    o.shown++;
    if (r[5] === 'yes') o.ment++;
    if (r[6] === 'yes') o.cite++;
    if (r[5] === 'yes' || r[6] === 'yes') o.present++;
    const touch = k => o.brands[k] || (o.brands[k] = { m: 0, c: 0, names: {} });
    const cm = splitSemi(r[7]), cc = splitSemi(r[8]);
    o.compMent += cm.length; o.compCite += cc.length;
    cm.forEach(n => { const b = touch(brandKey(n)); b.m++; b.names[n] = (b.names[n] || 0) + 1; });
    cc.forEach(d => { const b = touch(domainKey(d)); b.c++; b.names[d] = b.names[d] || 0; });
    const cl = touch('(client)');
    if (r[5] === 'yes') cl.m++;
    if (r[6] === 'yes') cl.c++;
  };
  rows.forEach(r => {
    if (r[9]) return;
    add(r[1], r);
    add('All engines', r);
  });
  return by;
}

function computeStageStats(rows) {
  const by = {};
  rows.forEach(r => {
    if (r[9]) return;
    const st = String(r[14] || '(no stage)').toLowerCase();
    const o = by[st] || (by[st] = { asked: 0, shown: 0, present: 0, posSum: 0, posN: 0, compMent: 0, ment: 0 });
    o.asked++;
    if (r[3] !== 'yes') return;
    o.shown++;
    if (r[5] === 'yes' || r[6] === 'yes') o.present++;
    if (r[5] === 'yes') o.ment++;
    o.compMent += splitSemi(r[7]).length;
    const p = Number(r[16]);
    if (p > 0) { o.posSum += p; o.posN++; }
  });
  return by;
}

function topDomains(srcRows, tab, limit) {
  const m = {};
  srcRows.forEach(r => {
    if (r[0] !== tab || !r[5]) return;
    const o = m[r[5]] || (m[r[5]] = { n: 0, type: r[6] });
    o.n++;
  });
  return Object.keys(m).map(d => [d, m[d].n, m[d].type]).sort((a, b) => b[1] - a[1]).slice(0, limit || 20);
}

/** Parses the AI's JSON list of generated queries into [{stage, query}]. */
function parseQueryList(text) {
  const m = String(text || '').match(/\[[\s\S]*\]/);
  if (!m) return [];
  let arr;
  try { arr = JSON.parse(m[0]); } catch (e) { return []; }
  const ok = { awareness: 1, comparison: 1, purchase: 1 };
  const seen = {}, out = [];
  arr.forEach(x => {
    const q = String((x && x.query) || '').trim();
    const st = String((x && x.stage) || '').trim().toLowerCase();
    if (!q || !ok[st] || seen[q.toLowerCase()]) return;
    seen[q.toLowerCase()] = 1;
    out.push({ stage: st, query: q });
  });
  return out;
}

function displayName(b) {
  const n = Object.keys(b.names).sort((x, y) => b.names[y] - b.names[x]);
  return n.length ? n[0] : '';
}

/* ======================= MENU & SETUP ======================= */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('AI Visibility')
    .addItem('1. Set up sheets', 'setupSheets')
    .addItem('2. Set an API key', 'setApiKey')
    .addItem('3. Generate 20 queries (7/7/6)', 'generateQueries')
    .addSeparator()
    .addItem('Run tracker now (new tab)', 'startRun')
    .addItem('Rebuild History tabs', 'rebuildHistory')
    .addSeparator()
    .addItem('Schedule daily run (8 AM)', 'scheduleDaily')
    .addItem('Schedule weekly run (Monday 8 AM)', 'scheduleWeekly')
    .addItem('Stop scheduled runs', 'stopSchedule')
    .addToUi();
}

function setupSheets() {
  const ss = SpreadsheetApp.getActive();
  const make = (name, headers, rows) => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      if (headers) sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      if (rows && rows.length) sh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
    }
    sh.setFrozenRows(1);
  };
  const cfgRows = [
    ['Client name', 'YourClient', 'Exact brand name as people write it'],
    ['Client aliases', 'Your Client', 'Comma separated spelling variations'],
    ['Client domains', 'yourclient.com', 'Comma separated. Used to detect CITATIONS (links to the client)'],
    ['Country code (gl)', 'us', 'Two letters: us, in, br, mx...'],
    ['Language code (hl)', 'en', 'en, es, pt...'],
    ['Repeats per query', '1', 'Ask each AI chatbot the same query N times (answers vary). 1-3 recommended. Google AIO is asked once.'],
    ['Category / niche', 'AI search visibility tracking software', 'Used to generate queries (menu 3). Plain words a buyer would use'],
    ['Buyer location (for purchase queries)', 'United States', 'Country or city used in "best X in <place>" queries'],
    ['Dry run', 'TRUE', 'TRUE = fake data, free, for testing. Set FALSE for real runs'],
    ['Brand extractor', 'Claude', 'Which AI reads each answer to list the competitor brands in it: ChatGPT, Gemini, Claude, or None (then competitors = cited sites only)'],
    ['Model - Brand extractor', 'claude-haiku-5-5', 'Use a small/cheap model. Needs that engine\'s API key']
  ];
  ENGINES.forEach(e => {
    cfgRows.push(['Use ' + e.label, e.key === 'SERPAPI_KEY' ? 'TRUE' : 'FALSE', 'TRUE/FALSE. Needs the API key: ' + e.key]);
    if (e.model) cfgRows.push(['Model - ' + e.label, e.model, 'Model names change: check the provider docs']);
  });
  make(SHEET.CONFIG, ['Setting', 'Value', 'Notes'], cfgRows);
  const cs = ss.getSheetByName(SHEET.CONFIG);   // add any rows missing from an older Config tab
  const have = cs.getDataRange().getValues().map(r => String(r[0]).trim());
  cfgRows.forEach(r => { if (have.indexOf(r[0]) < 0) cs.appendRow(r); });
  make(SHEET.COMP, ['Name', 'Aliases (comma separated)', 'Domains (comma separated)'], null);
  make(SHEET.Q, ['Query', 'Stage'], [
    ['best ad tracking tools for small business', 'purchase'],
    ['how do I know which ads are driving sales', 'awareness'],
    ['# lines starting with # are ignored', '']
  ]);
  make(SHEET.SRC, SRC_HEADERS, null);
  notify('Sheets are ready. Fill in Config and Queries. The Competitors tab is OPTIONAL (competitors are found automatically).');
}

function setApiKey() {
  const ui = SpreadsheetApp.getUi();
  const names = ENGINES.map(e => e.label).join(', ');
  const r1 = ui.prompt('Which engine?', 'Type exactly one of: ' + names, ui.ButtonSet.OK_CANCEL);
  if (r1.getSelectedButton() !== ui.Button.OK) return;
  const eng = ENGINES.filter(e => e.label.toLowerCase() === r1.getResponseText().trim().toLowerCase())[0];
  if (!eng) { notify('Engine name not recognised.', true); return; }
  const r2 = ui.prompt(eng.label + ' API key', 'Paste the key (stored privately in Script Properties):', ui.ButtonSet.OK_CANCEL);
  if (r2.getSelectedButton() !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().setProperty(eng.key, r2.getResponseText().trim());
  notify(eng.label + ' key saved.');
}

/* ======================= READ INPUTS ======================= */

/** 'https://www.Example.com/path?x' -> 'example.com' (so a pasted URL still works). */
function normalizeDomain(d) {
  return String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0];
}

function splitList(v) { return String(v || '').split(',').map(s => s.trim()).filter(Boolean); }

function getConfig() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.CONFIG);
  if (!sh) throw new Error('Config tab not found. Run "1. Set up sheets" first.');
  const map = {};
  sh.getDataRange().getValues().slice(1).forEach(r => { map[String(r[0]).trim()] = r[1]; });
  const reps = parseInt(map['Repeats per query'], 10);
  const props = PropertiesService.getScriptProperties();
  const dryRun = String(map['Dry run']).toUpperCase() === 'TRUE';
  const engines = ENGINES.filter(e => String(map['Use ' + e.label]).toUpperCase() === 'TRUE')
    .map(e => ({ def: e, model: String(map['Model - ' + e.label] || e.model).trim(),
      key: dryRun ? null : props.getProperty(e.key) }));
  const exLabel = String(map['Brand extractor'] || 'None').trim().toLowerCase();
  const exDef = ENGINES.filter(e => e.label.toLowerCase() === exLabel && EXTRACT[e.label])[0];
  const extractor = exDef ? { label: exDef.label, model: String(map['Model - Brand extractor'] || exDef.model).trim(),
    key: dryRun ? null : props.getProperty(exDef.key) } : null;
  return {
    category: String(map['Category / niche'] || '').trim(),
    location: String(map['Buyer location (for purchase queries)'] || '').trim(),
    clientName: String(map['Client name'] || '').trim(),
    clientAliases: splitList(map['Client aliases']),
    clientDomains: splitList(map['Client domains']).map(normalizeDomain).filter(Boolean),
    country: String(map['Country code (gl)'] || 'us').trim().toLowerCase(),
    lang: String(map['Language code (hl)'] || 'en').trim().toLowerCase(),
    repeats: Math.min(Math.max(isNaN(reps) ? 1 : reps, 1), 5),
    dryRun: dryRun,
    engines: engines,
    extractor: extractor,
    extractorOn: !!extractor && (dryRun || !!extractor.key)
  };
}

function getCompetitors() { // OPTIONAL manual list: merges spelling variants, adds known domains
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.COMP);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().filter(r => String(r[0]).trim())
    .map(r => ({ name: String(r[0]).trim(), aliases: splitList(r[1]), domains: splitList(r[2]).map(normalizeDomain).filter(Boolean) }));
}

function getQueries() { // [{q, stage}]; column B (Stage) is optional
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET.Q);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues()
    .map(r => ({ q: String(r[0]).trim(), stage: String(r[1] || '').trim().toLowerCase() }))
    .filter(x => x.q && x.q.charAt(0) !== '#');
}

function buildTasks(queries, cfg) {
  const tasks = [];
  queries.forEach(q => cfg.engines.forEach(e => {
    const n = e.def.repeatable ? cfg.repeats : 1;
    for (let i = 1; i <= n; i++) tasks.push({ q: q.q, stage: q.stage, e: e, rep: i });
  }));
  return tasks;
}

/* ======================= RUNNER ======================= */

function startRun() {
  try {
    const cfg = getConfig();
    if (!cfg.clientName) throw new Error('Fill in "Client name" on the Config tab.');
    if (!cfg.engines.length) throw new Error('Turn on at least one engine ("Use ..." = TRUE) in Config.');
    if (!cfg.dryRun) {
      const missing = cfg.engines.filter(e => !e.key).map(e => e.def.label);
      if (missing.length) throw new Error('Missing API key for: ' + missing.join(', ') + '. Use menu 2. Set an API key.');
      if (cfg.extractor && !cfg.extractor.key) notify('No ' + cfg.extractor.label + ' key: competitors will be taken from cited sites only.', true);
    }
    const queries = getQueries();
    if (!queries.length) throw new Error('No queries found on the Queries tab.');
    const tasks = buildTasks(queries, cfg);
    if (!cfg.dryRun && tasks.length > 150) {
      let ok = true;
      try {
        const ui = SpreadsheetApp.getUi();
        ok = ui.alert('Large run', tasks.length + ' answer requests (plus one brand-extraction request per answer) will be billed. Continue?',
          ui.ButtonSet.YES_NO) === ui.Button.YES;
      } catch (e) { /* scheduled run */ }
      if (!ok) return;
    }
    const ss = SpreadsheetApp.getActive();
    const tz = ss.getSpreadsheetTimeZone();
    const runNo = ss.getSheets().filter(x => x.getName().indexOf(RUN_PREFIX) === 0).length + 1;
    let name = RUN_PREFIX + Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HHmm') + (cfg.dryRun ? ' (dry)' : '');
    let n = 2; const base = name;
    while (ss.getSheetByName(name)) name = base + '-' + (n++);
    const sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, RUN_HEADERS.length).setValues([RUN_HEADERS]).setFontWeight('bold').setWrap(true);
    sh.setFrozenRows(1);
    if (!ss.getSheetByName(SHEET.SRC)) {
      const s2 = ss.insertSheet(SHEET.SRC);
      s2.getRange(1, 1, 1, SRC_HEADERS.length).setValues([SRC_HEADERS]).setFontWeight('bold');
      s2.setFrozenRows(1);
    }
    PropertiesService.getScriptProperties().setProperty('RUN', JSON.stringify({ tab: name, next: 0, total: tasks.length, runNo: runNo,
      date: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd') }));
    notify('Run started on tab "' + name + '": ' + tasks.length + ' queries x engines' + (cfg.dryRun ? ' (DRY RUN, fake data)' : ''));
    continueRun();
  } catch (e) {
    notify('Error: ' + safeError(e), true);
  }
}

function continueRun() {
  removeTriggers('continueRun');
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty('RUN');
  if (!raw) return;
  const state = JSON.parse(raw);
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(state.tab);
  if (!sh) { props.deleteProperty('RUN'); return; }
  const srcSheet = ss.getSheetByName(SHEET.SRC);
  const cfg = getConfig();
  const manual = getCompetitors();
  const tasks = buildTasks(getQueries(), cfg);
  const start = Date.now();

  while (state.next < tasks.length) {
    if (Date.now() - start > TIME_BUDGET_MS) {
      props.setProperty('RUN', JSON.stringify(state));
      ScriptApp.newTrigger('continueRun').timeBased().after(60 * 1000).create();
      notify('Paused at ' + state.next + '/' + tasks.length + '. Will resume automatically.');
      return;
    }
    const chunk = tasks.slice(state.next, state.next + CHUNK);
    let items;
    if (cfg.dryRun) {
      items = chunk.map(t => { const m = mockRun(cfg); return { t: t, res: m.res, brands: cfg.extractorOn ? m.brands : null, err: '' }; });
    } else {
      items = fetchAnswers(chunk, cfg);
      if (cfg.extractorOn) extractBrands(items, cfg);
    }
    const rows = [], srcRows = [];
    items.forEach(it => {
      const out = analyzeAnswer(it.t, it.res, it.brands === undefined ? null : it.brands, it.err, cfg, manual, state.tab,
        { date: state.date, runNo: state.runNo });
      rows.push(out.row); out.src.forEach(x => srcRows.push(x));
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, RUN_HEADERS.length).setValues(rows);
    if (srcRows.length) srcSheet.getRange(srcSheet.getLastRow() + 1, 1, srcRows.length, SRC_HEADERS.length).setValues(srcRows);
    state.next += chunk.length;
    props.setProperty('RUN', JSON.stringify(state));
    if (!cfg.dryRun) Utilities.sleep(500);
  }
  props.deleteProperty('RUN');
  rebuildHistory();
  notify('Run finished. See tab "' + state.tab + '", Gap analysis and History.');
}

/** Sends a chunk in parallel; retries failures once. Returns [{t,res,err}] */
function fetchAnswers(chunk, cfg) {
  const reqs = chunk.map(t => t.e.def.build(t.q, cfg, t.e.key, t.e.model));
  let resps;
  try { resps = UrlFetchApp.fetchAll(reqs); } catch (e) { resps = chunk.map(() => null); }
  return chunk.map((t, i) => {
    let resp = resps[i];
    const bad = r => !r || r.getResponseCode() === 429 || r.getResponseCode() >= 500;
    if (bad(resp)) {
      Utilities.sleep(2000);
      try { resp = UrlFetchApp.fetch(reqs[i].url, reqs[i]); }
      catch (e) { return { t: t, res: null, err: safeError(e, t.e.key) }; }
    }
    try {
      let data = {};
      try { data = JSON.parse(resp.getContentText()); } catch (e) { /* not JSON */ }
      if (resp.getResponseCode() >= 400 && !data.error) throw new Error('HTTP ' + resp.getResponseCode());
      return { t: t, res: t.e.def.parse(data, cfg, t.e.key), err: '' };
    } catch (e) {
      return { t: t, res: null, err: safeError(e, t.e.key) };
    }
  });
}

function extractionPrompt(query, answer) {
  return 'Question: ' + query + '\n\nAnswer:\n' + clip(answer, 6000) + '\n\n'
    + 'List every company, product or service that this answer recommends or names as an option for the question. '
    + 'Do NOT include the AI assistant itself, search engines, generic terms, or publishers/news sites. '
    + 'Reply with ONLY a JSON array of brand names, for example ["Brand A","Brand B"]. Reply [] if there are none.';
}

function parseBrandList(text) {
  const m = String(text || '').match(/\[[\s\S]*\]/);
  if (!m) return null;
  try {
    const arr = JSON.parse(m[0]);
    return arr.filter(x => typeof x === 'string' && x.trim() && x.length <= 60).slice(0, 25);
  } catch (e) { return null; }
}

/** Adds it.brands to each answered item (null if extraction failed -> falls back to cited sites). */
function extractBrands(items, cfg) {
  const ex = cfg.extractor;
  const targets = items.filter(it => it.res && it.res.shown);
  if (!targets.length) return;
  const reqs = targets.map(it => EXTRACT[ex.label](extractionPrompt(it.t.q, it.res.text), ex.key, ex.model));
  let resps;
  try { resps = UrlFetchApp.fetchAll(reqs); } catch (e) { resps = targets.map(() => null); }
  targets.forEach((it, i) => {
    it.brands = null;
    try {
      const r = resps[i];
      if (!r || r.getResponseCode() >= 400) return;
      const text = EXTRACT_PARSE[ex.label](JSON.parse(r.getContentText())).text;
      it.brands = parseBrandList(text);
    } catch (e) { it.brands = null; }
  });
}

function mockRun(cfg) {
  if (Math.random() > 0.8) return { res: { shown: false, text: '', sources: [] }, brands: [] };
  const pool = [{ n: 'Alpha Tool', d: 'alphatool.com' }, { n: 'Beta Analytics', d: 'betaanalytics.io' },
    { n: 'Gamma AI', d: 'gamma.ai' }, { n: cfg.clientName, d: cfg.clientDomains[0] || 'client.com' }];
  const chosen = pool.filter(() => Math.random() > 0.45);
  const sources = chosen.filter(() => Math.random() > 0.4).map(p => ({ link: 'https://' + p.d + '/features',
    title: p.n + ' features', snippet: 'Sample page excerpt for ' + p.n, usedFor: 'Sample claim supported by ' + p.n }));
  sources.push({ link: 'https://www.g2.com/categories/x', title: 'Best tools - G2', snippet: '', usedFor: 'Roundup listing' });
  return { res: { shown: true, text: 'Popular options include ' + chosen.map(p => p.n).join(', ') + '.', sources: sources },
    brands: chosen.map(p => p.n) };
}

/* ======================= HISTORY, GAPS, DISCOVERY ======================= */

function rebuildHistory() {
  const ss = SpreadsheetApp.getActive();
  const cfgName = getConfig().clientName;
  const runTabs = ss.getSheets().filter(s => s.getName().indexOf(RUN_PREFIX) === 0 && s.getLastRow() >= 1
    && s.getRange(1, 5).getValue() === 'Case');
  const hHead = ['Run tab', 'Engine', 'Queries asked', 'Answers shown', 'Answer rate (AIO trigger rate for Google)',
    'Client mentioned', 'Client cited', 'Brand presence (mentioned or cited ÷ answers shown)',
    'Overall visibility (present ÷ all asked)', 'Client ÷ competitor mentions', 'Share of voice (client ÷ client+competitors)',
    'Citation share (client ÷ client+competitor sites cited)'];
  const bHead = ['Run tab', 'Engine', 'Brand', 'Mention rate (÷ answers shown)', 'Citation rate (÷ answers shown)'];
  const hRows = [], bRows = [], disc = {};
  let allAnswers = 0, latest = null, latestRows = null;

  runTabs.forEach(tab => {
    if (tab.getLastRow() < 2) return;
    const rows = tab.getRange(2, 1, tab.getLastRow() - 1, RUN_HEADERS.length).getValues();
    if (!latest || tab.getName() > latest) { latest = tab.getName(); latestRows = rows; }
    const stats = computeStats(rows);
    Object.keys(stats).sort((a, b) => (a === 'All engines') - (b === 'All engines') || a.localeCompare(b)).forEach(eng => {
      const o = stats[eng];
      hRows.push([tab.getName(), eng, o.total, o.shown, safeDiv(o.shown, o.total), o.ment, o.cite,
        safeDiv(o.present, o.shown), safeDiv(o.present, o.total), safeDiv(o.ment, o.compMent),
        safeDiv(o.ment, o.ment + o.compMent), safeDiv(o.cite, o.cite + o.compCite)]);
      Object.keys(o.brands).forEach(k => {
        const b = o.brands[k];
        bRows.push([tab.getName(), eng, k === '(client)' ? cfgName + ' (client)' : (displayName(b) || k),
          safeDiv(b.m, o.shown), safeDiv(b.c, o.shown)]);
      });
    });
    rows.forEach(r => {
      if (r[9] || r[3] !== 'yes') return;
      allAnswers++;
      splitSemi(r[7]).forEach(n => {
        const k = brandKey(n);
        const d = disc[k] || (disc[k] = { names: {}, answers: 0, engines: {}, domains: {} });
        d.answers++; d.names[n] = (d.names[n] || 0) + 1; d.engines[r[1]] = 1;
      });
      splitSemi(r[8]).forEach(dom => {
        const k = domainKey(dom);
        if (disc[k]) disc[k].domains[dom] = 1;
      });
    });
  });

  const write = (name, head, rows, pctCols) => {
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.clear();
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setWrap(true);
    if (rows.length) {
      sh.getRange(2, 1, rows.length, head.length).setValues(rows);
      (pctCols || []).forEach(c => sh.getRange(2, c, rows.length, 1).setNumberFormat('0%'));
    }
    sh.setFrozenRows(1);
    return sh;
  };
  write(SHEET.HIST, hHead, hRows, [5, 8, 9, 10, 11, 12]);
  write(SHEET.BRAND, bHead, bRows, [4, 5]);

  const dRows = Object.keys(disc).map(k => disc[k]).sort((a, b) => b.answers - a.answers).slice(0, 60)
    .map(d => [displayName(d), d.answers, safeDiv(d.answers, allAnswers), Object.keys(d.engines).join(', '),
      Object.keys(d.domains).join(', ')]);
  write(SHEET.DISC, ['Brand (auto-discovered)', 'Answers mentioning it', '% of all answers (all runs)',
    'Engines', 'Sites cited'], dRows, [3]);

  const gHead = ['Query', 'Engine', 'Competitors mentioned', 'Competitor sites cited',
    'Sources & what the answer used them for', 'AI answer'];
  const gRows = (latestRows || []).filter(r => r[3] === 'yes' && !r[9] && r[5] !== 'yes' && r[6] !== 'yes')
    .map(r => [r[0], r[1], r[7], r[8], r[11], r[10]]);
  const gs = write(SHEET.GAP, gHead, gRows, []);
  gs.getRange(1, 8).setValue(latest ? 'From latest run tab: ' + latest : '');
  rebuildSummary(latest, latestRows || [], cfgName);
}

/* ======================= SUMMARY (the "summary.md" of the latest run) ======================= */

function rebuildSummary(tab, rows, clientName) {
  if (!tab) return;
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(SHEET.SUM) || ss.insertSheet(SHEET.SUM);
  sh.clear();
  const stats = computeStats(rows)['All engines'];
  let r = 1;
  const title = (t) => { sh.getRange(r, 1).setValue(t).setFontWeight('bold').setFontSize(12); r++; };
  const table = (head, data, pctCols) => {
    sh.getRange(r, 1, 1, head.length).setValues([head]).setFontWeight('bold').setWrap(true);
    if (data.length) {
      sh.getRange(r + 1, 1, data.length, head.length).setValues(data);
      (pctCols || []).forEach(c => sh.getRange(r + 1, c, data.length, 1).setNumberFormat('0%'));
    }
    r += data.length + 2;
  };

  title('Summary of latest run: ' + tab + '  (all engines combined)');
  r++;
  title('1. Mention rate per brand');
  const brandRows = [];
  if (stats) {
    Object.keys(stats.brands).forEach(k => {
      const b = stats.brands[k];
      brandRows.push([k === '(client)' ? clientName + ' (client)' : (displayName(b) || k), b.m,
        safeDiv(b.m, stats.shown), b.c, safeDiv(b.c, stats.shown)]);
    });
    brandRows.sort((a, b) => b[1] - a[1]);
  }
  table(['Brand', 'Answers mentioning it', 'Mention rate (÷ answers shown)', 'Answers citing its site',
    'Citation rate (÷ answers shown)'], brandRows, [3, 5]);

  title('2. Client by query stage');
  const st = computeStageStats(rows);
  const order = ['awareness', 'comparison', 'purchase'];
  const keys = order.filter(k => st[k]).concat(Object.keys(st).filter(k => order.indexOf(k) < 0));
  table(['Stage', 'Queries asked', 'Answers shown', 'Client present (mentioned or cited)', 'Presence rate',
    'Avg client position when mentioned', 'Competitor mentions'],
  keys.map(k => { const o = st[k];
    return [k, o.asked, o.shown, o.present, safeDiv(o.present, o.shown), o.posN ? o.posSum / o.posN : '', o.compMent]; }), [5]);

  title('3. Top cited domains');
  const srcSheet = ss.getSheetByName(SHEET.SRC);
  const srcRows = (srcSheet && srcSheet.getLastRow() > 1)
    ? srcSheet.getRange(2, 1, srcSheet.getLastRow() - 1, SRC_HEADERS.length).getValues() : [];
  table(['Domain', 'Times cited', 'Type'], topDomains(srcRows, tab, 20), []);
  sh.setColumnWidth(1, 260);
}

/* ======================= QUERY GENERATOR (7 awareness / 7 comparison / 6 purchase) ======================= */

function collectSuggestions(seeds, cfg, key) {
  const out = {};
  const get = params => {
    try {
      const r = UrlFetchApp.fetch('https://serpapi.com/search.json?' + qs(params), { muteHttpExceptions: true });
      return JSON.parse(r.getContentText());
    } catch (e) { return {}; }
  };
  seeds.forEach(sd => {
    const d = get({ engine: 'google_autocomplete', q: sd, gl: cfg.country, hl: cfg.lang, api_key: key });
    (d.suggestions || []).forEach(x => { if (x && x.value) out[x.value] = 1; });
    Utilities.sleep(200);
  });
  const d2 = get({ engine: 'google', q: seeds[0], gl: cfg.country, hl: cfg.lang, api_key: key });
  (d2.related_questions || []).forEach(x => { if (x && x.question) out[x.question] = 1; });
  (d2.related_searches || []).forEach(x => { if (x && x.query) out[x.query] = 1; });
  return Object.keys(out).slice(0, 70);
}

function buildQueryPrompt(cfg, competitors, suggestions) {
  return 'You are helping a marketing analyst test how AI assistants and Google answer real buying questions.\n'
    + 'Category: ' + cfg.category + '\n'
    + 'Buyer location: ' + (cfg.location || 'not specified') + '\n'
    + 'Language: ' + cfg.lang + '\n'
    + 'Client brand (NEVER put this name in any query): ' + cfg.clientName + '\n'
    + 'Known competitors (use for comparison queries; if empty, use well-known real brands in this category): '
    + (competitors.length ? competitors.join(', ') : '(none yet)') + '\n\n'
    + 'Real recent search suggestions from Google autocomplete / People Also Ask (use them as inspiration for wording):\n'
    + (suggestions.length ? suggestions.join('\n') : '(not available)') + '\n\n'
    + 'Write EXACTLY 20 queries a real person would type or say, in a casual human voice (lowercase is fine, vary the length, no marketing jargon, no duplicates):\n'
    + '- 7 "awareness" queries (e.g. "what is the best way to ...", "how do I ...", "why is ...")\n'
    + '- 7 "comparison" queries (e.g. "X vs Y", "alternatives to X", "is X better than Y")\n'
    + '- 6 "purchase" queries (e.g. "best <category> in <location>", "which should I buy", price or fit questions)\n'
    + 'Reply with ONLY a JSON array of 20 objects like {"stage":"awareness","query":"..."}. No other text.';
}

function generateQueries() {
  try {
    const cfg = getConfig();
    if (cfg.dryRun) { notify('Set Dry run = FALSE first: query generation uses live search suggestions and an AI model.', true); return; }
    if (!cfg.extractor || !cfg.extractor.key) throw new Error('Set "Brand extractor" in Config (ChatGPT, Gemini or Claude) and add that API key. It also writes the queries.');
    if (!cfg.category) throw new Error('Fill in "Category / niche" on the Config tab.');
    if (!cfg.clientName) throw new Error('Fill in "Client name" on the Config tab.');
    const ss = SpreadsheetApp.getActive();
    const qsh = ss.getSheetByName(SHEET.Q) || ss.insertSheet(SHEET.Q);
    if (qsh.getLastRow() > 3) {
      try {
        const ui = SpreadsheetApp.getUi();
        if (ui.alert('Replace queries?', 'This replaces everything on the Queries tab with 20 new queries. Continue?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
      } catch (e) { /* no UI */ }
    }
    const disc = ss.getSheetByName(SHEET.DISC);
    const comps = (disc && disc.getLastRow() > 1)
      ? disc.getRange(2, 1, Math.min(4, disc.getLastRow() - 1), 1).getValues().map(r => String(r[0])).filter(Boolean) : [];
    const serpKey = PropertiesService.getScriptProperties().getProperty('SERPAPI_KEY');
    const c = cfg.category;
    const seeds = ['best ' + c, 'what is the best way to ' + c, c + ' vs', 'which ' + c + ' should i buy', c + ' for small business']
      .concat(comps.slice(0, 2).map(x => 'alternatives to ' + x));
    const suggestions = serpKey ? collectSuggestions(seeds, cfg, serpKey) : [];
    const prompt = buildQueryPrompt(cfg, comps, suggestions);
    const req = EXTRACT[cfg.extractor.label](prompt, cfg.extractor.key, cfg.extractor.model, 2500);
    const resp = UrlFetchApp.fetch(req.url, req);
    const text = EXTRACT_PARSE[cfg.extractor.label](JSON.parse(resp.getContentText())).text;
    const list = parseQueryList(text);
    if (!list.length) throw new Error('The AI did not return a usable query list. Try again.');
    qsh.clear();
    qsh.getRange(1, 1, 1, 2).setValues([['Query', 'Stage']]).setFontWeight('bold');
    qsh.getRange(2, 1, list.length, 2).setValues(list.map(x => [x.query, x.stage]));
    qsh.setFrozenRows(1);
    const n = st => list.filter(x => x.stage === st).length;
    notify('Wrote ' + list.length + ' queries (awareness ' + n('awareness') + ', comparison ' + n('comparison')
      + ', purchase ' + n('purchase') + ')' + (serpKey ? ' using live Google suggestions.' : ' (no SerpApi key: AI only). Review and edit them.'));
  } catch (e) {
    notify('Error: ' + safeError(e), true);
  }
}

/* ======================= SCHEDULING & HELPERS ======================= */

function scheduleDaily() {
  removeTriggers('startRun');
  ScriptApp.newTrigger('startRun').timeBased().everyDays(1).atHour(8).create();
  notify('Daily run scheduled (~8 AM, sheet time zone). Make sure Dry run = FALSE. Each run adds a tab.');
}

function scheduleWeekly() {
  removeTriggers('startRun');
  ScriptApp.newTrigger('startRun').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).create();
  notify('Weekly run scheduled (Mondays ~8 AM, sheet time zone). Make sure Dry run = FALSE.');
}

function stopSchedule() {
  removeTriggers('startRun');
  removeTriggers('continueRun');
  notify('Scheduled runs removed.');
}

function removeTriggers(fnName) {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === fnName)
    .forEach(t => ScriptApp.deleteTrigger(t));
}

function notify(msg, isError) {
  try { SpreadsheetApp.getActive().toast(msg, 'AI Visibility', isError ? 10 : 5); } catch (e) { /* scheduled run */ }
  if (isError) console.error(msg); else console.log(msg);
}
