'use strict';
/* TORCHBEARER: Kenaz's optional AI research companion.
   Bring-your-own OpenRouter key, kept only in this browser and sent only to OpenRouter.
   Everything in app.js works without it; these functions plug into hooks app.js checks for.

   What it does that a plain chatbot can't:
   - Era words: turns a modern search ("ufo") into the words people printed at the time ("airship", "strange light").
     A built-in list works offline; the AI covers anything else.
   - Read it: reads a scanned newspaper clipping itself, fixes the machine-read text, decodes old slang,
     scores how strange the account is, and draws the places it mentions on the globe as a story thread.
   - Look closer: dates an old photo or map from visual clues and checks the catalog date.
   - Rumor trail: after Trace reprints, shows how one story changed as papers copied it town to town.
   - Guided tour: a curator walks you through whatever a museum wing just found, citing each item by number.
   - Investigator: reads your case file, runs its own archive searches, and writes a cited dossier. */

const AI_URL = 'https://openrouter.ai/api/v1/chat/completions';
const AI_FALLBACK_MODEL = 'google/gemini-2.5-flash';
const AI = {
  key: store.get('ai.key', ''),
  model: store.get('ai.model', ''),
  auto: store.get('ai.auto', ''),
  era: store.get('ai.era', true),
  cap: store.get('ai.cap', 3),
  spend: store.get('ai.spend', { month: '', usd: 0, calls: 0, all: 0 }),
  cache: store.get('ai.cache', {}),
  models: null
};
{ const ct = store.get('ai.topic', null); if (ct && ct.q && ct.q.length) TOPICS.custom = ct; }

const TORCH_VOICE = 'You are the Torchbearer, the research companion inside Kenaz, an app for exploring old maps, photos, newspapers and strange history. Be accurate, concrete and brief. Plain modern English. Never invent quotes, sources or facts; when you infer, say "probably". Reply with one JSON object only, no markdown, no commentary.';

/* ---------- plumbing ---------- */
const monthKey = () => new Date().toISOString().slice(0, 7);
function aiMonth() { if (AI.spend.month !== monthKey()) { AI.spend.month = monthKey(); AI.spend.usd = 0; AI.spend.calls = 0; store.set('ai.spend', AI.spend); } }
function aiAddSpend(c) { aiMonth(); AI.spend.usd += c || 0; AI.spend.all += c || 0; AI.spend.calls++; store.set('ai.spend', AI.spend); }
const usd = v => v == null ? '' : v === 0 ? '$0' : v < 0.01 ? '$' + v.toFixed(4) : '$' + v.toFixed(2);
const aiModel = () => AI.model || AI.auto || AI_FALLBACK_MODEL;
function aiErr(kind, msg) { const e = new Error(msg); e.kind = kind; return e; }

function aiCacheGet(k) { const v = AI.cache[k]; return v ? v.v : null; }
function aiCacheSet(k, v) {
  AI.cache[k] = { t: Date.now(), v };
  const keys = Object.keys(AI.cache);
  if (keys.length > 200) keys.sort((a, b) => AI.cache[a].t - AI.cache[b].t).slice(0, keys.length - 200).forEach(x => delete AI.cache[x]);
  store.set('ai.cache', AI.cache);
}

// Models answer with JSON, sometimes wrapped in fences or a sentence. Take the first whole object.
function aiJSON(s) {
  s = String(s || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(s); } catch (e) { /* fall through */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { /* give up */ } }
  return null;
}

async function aiCall({ system, text, images = [], maxTokens = 1500, ms = 90000 }) {
  if (!AI.key) throw aiErr('nokey', 'Add your OpenRouter key to wake the Torchbearer.');
  aiMonth();
  if (AI.cap > 0 && AI.spend.usd >= AI.cap) throw aiErr('cap', `You've reached your ${usd(AI.cap)} limit for this month. You can raise it under the flame button.`);
  if (!AI.model && !AI.auto) await aiLoadModels().catch(() => null);
  const imgs = images.filter(Boolean);
  const content = imgs.length ? [{ type: 'text', text }, ...imgs.map(u => ({ type: 'image_url', image_url: { url: u } }))] : text;
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), ms);
  let r, d;
  try {
    r = await fetch(AI_URL, {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + AI.key, 'Content-Type': 'application/json', 'HTTP-Referer': location.origin + location.pathname, 'X-Title': 'Kenaz' },
      body: JSON.stringify({ model: aiModel(), messages: [{ role: 'system', content: TORCH_VOICE + '\n\n' + system }, { role: 'user', content }], max_tokens: maxTokens, temperature: 0.3, usage: { include: true } })
    });
    d = await r.json().catch(() => ({}));
  } catch (e) {
    throw aiErr('net', e.name === 'AbortError' ? 'The AI took too long to answer. Try again.' : 'Couldn\'t reach OpenRouter. Check your connection.');
  } finally { clearTimeout(timer); }
  const choice = d.choices && d.choices[0];
  const em = (d.error && d.error.message) || (choice && choice.error && choice.error.message) || '';
  if (!r.ok || d.error || (choice && choice.error)) {
    const code = r.ok ? (d.error && d.error.code) || (choice.error && choice.error.code) : r.status;
    if (code === 401) throw aiErr('key', 'OpenRouter didn\'t accept the key. Check it under the flame button.');
    if (code === 402) throw aiErr('credit', 'Your OpenRouter account is out of credit. Add some at openrouter.ai, or switch to a free model.');
    if (code === 429) throw aiErr('busy', 'OpenRouter says too many requests right now. Free models are limited; wait a minute or pick another model.');
    if (code === 404 || /model/i.test(em)) throw aiErr('model', `That model isn't available (${cut(em, 100)}). Pick another under the flame button.`);
    throw aiErr('other', cut(em || 'OpenRouter error ' + code, 180));
  }
  const cost = d.usage && typeof d.usage.cost === 'number' ? d.usage.cost : 0;
  aiAddSpend(cost);
  const msg = choice && choice.message && choice.message.content;
  const out = Array.isArray(msg) ? msg.map(x => x.text || '').join('') : String(msg || '');
  const json = aiJSON(out);
  if (!json) throw aiErr('shape', 'The AI answered in a shape Kenaz couldn\'t read. Try again, or pick another model.');
  return { json, cost, model: d.model || aiModel() };
}

// Send pictures as data so the model sees exactly what's on screen. If the archive blocks that, send the link.
async function aiImage(url, max = 1600) {
  if (!url) return null;
  try {
    const r = await fetch(url, { mode: 'cors', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('http ' + r.status);
    const bm = await createImageBitmap(await r.blob());
    const k = Math.min(1, max / Math.max(bm.width, bm.height));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } catch (e) { return url; }
}

/* models: picked from OpenRouter's public list so the defaults stay current */
async function aiLoadModels() {
  if (AI.models) return AI.models;
  const d = await getJSON('https://openrouter.ai/api/v1/models', { ms: 15000 });
  AI.models = (d.data || []).filter(m => ((m.architecture && m.architecture.input_modalities) || []).includes('image') && ((m.architecture && m.architecture.output_modalities) || ['text']).includes('text'))
    .map(m => ({ id: m.id, name: m.name || m.id, inUSD: parseFloat((m.pricing && m.pricing.prompt) || '0') * 1e6, outUSD: parseFloat((m.pricing && m.pricing.completion) || '0') * 1e6, ctx: m.context_length || 0 }))
    .filter(m => m.inUSD >= 0 && m.outUSD >= 0 && !/^openrouter\//.test(m.id) && !/\(batch\)|router/i.test(m.name))
    .sort((a, b) => a.inUSD - b.inUSD || a.name.localeCompare(b.name));
  const thrifty = aiPreset('thrifty');
  if (thrifty && !AI.auto) { AI.auto = thrifty.id; store.set('ai.auto', AI.auto); }
  return AI.models;
}
function aiPreset(kind) {
  const list = AI.models || [];
  const ver = id => { const m = /-(\d+(?:\.\d+)?)/.exec(id); return m ? parseFloat(m[1]) : 0; };
  const newest = re => list.filter(m => re.test(m.id)).sort((a, b) => ver(b.id) - ver(a.id) || a.id.length - b.id.length)[0];
  if (kind === 'thrifty') return newest(/^google\/gemini-[\d.]+-flash$/) || newest(/^google\/gemini-[\d.]+-flash/) || newest(/^openai\/gpt-[\d.]+-mini$/);
  if (kind === 'sharp') return newest(/^google\/gemini-[\d.]+-pro$/) || newest(/^openai\/gpt-[\d.]+$/);
  if (kind === 'free') return list.filter(m => /:free$/.test(m.id)).sort((a, b) => b.ctx - a.ctx)[0];
  return null;
}

/* ---------- small UI parts ---------- */
function aiBox(label, icon) {
  const cost = h('span', { class: 'cost' });
  const body = h('div');
  const el = h('div', { class: 'ai', 'aria-live': 'polite' }, h('div', { class: 'hd' }, ico(icon || 'flame'), label, cost), body);
  return {
    el, body,
    think(t) { body.replaceChildren(h('div', { class: 'thinking' }, h('i'), t)); },
    cost(v, cached) { cost.textContent = cached ? 'saved earlier · free' : v ? usd(v) : ''; },
    fail(e) {
      const kids = [h('p', { text: e.message || 'Something went wrong.' })];
      if (['nokey', 'key', 'credit', 'model', 'cap'].includes(e.kind)) kids.push(h('div', { class: 'row' }, h('button', { class: 'btn ai', type: 'button', onclick: () => openTorch() }, ico('flame'), 'Torchbearer settings')));
      body.replaceChildren(...kids);
    }
  };
}
function aiNudge() {
  return h('div', { class: 'ai' }, h('div', { class: 'hd' }, ico('flame'), 'Torchbearer is asleep'),
    h('p', { text: 'This needs an OpenRouter key. A reading usually costs well under a cent, and there are free models too.' }),
    h('div', { class: 'row' }, h('button', { class: 'btn ai', type: 'button', onclick: () => openTorch(true) }, ico('key'), 'Wake it up')));
}
// Turns "[3]" or "[E2]" in AI text, plus a refs list, into tappable number chips.
function citeLine(tag, text, refs, open) {
  const el = h(tag);
  const parts = String(text || '').split(/\[((?:[CE])?\d+)\]/);
  parts.forEach((p, i) => { if (i % 2) el.append(chip(p, open)); else if (p) el.append(p); });
  for (const r of (refs || [])) if (!String(text || '').includes(`[${r}]`)) el.append(chip(String(r), open));
  return el;
}
function chip(ref, open) {
  ref = String(ref).replace(/[^\dCE]/gi, '').toUpperCase();
  return h('button', { class: 'cite' + (ref[0] === 'E' ? ' ev' : ''), type: 'button', text: ref, 'aria-label': 'Open item ' + ref, onclick: e => { e.stopPropagation(); open(ref); } });
}
function list(arr, fn) { const ul = h('ul'); for (const x of (arr || []).filter(Boolean)) ul.append(fn(x)); return ul.children.length ? ul : null; }
function meter(n) { n = clamp(Math.round(+n || 0), 0, 5); return h('div', { class: 'meter', 'aria-label': `${n} of 5` }, [0, 1, 2, 3, 4].map(i => h('i', { class: i < n ? 'on' : '' }))); }
const strs = a => (Array.isArray(a) ? a : []).map(x => typeof x === 'string' ? x : x && (x.name || x.text || x.q) || '').map(s => String(s).trim()).filter(Boolean);

/* ---------- settings: the flame button ---------- */
function openTorch(needKey) {
  aiMonth();
  const kids = [
    h('div', { class: 'kick', style: '--c:var(--c-ai)' }, ico('flame'), 'Torchbearer'),
    h('div', { class: 'ttl' }, needKey && !AI.key ? 'Wake the ' : 'Your ', h('i', { text: needKey && !AI.key ? 'Torchbearer' : 'research companion' })),
    h('p', { class: 'body', text: 'An optional AI that works the archives with you. Everything else in Kenaz works without it.' }),
    h('ol', { class: 'tb-list' },
      h('li', {}, h('b', { text: 'Era words. ' }), 'Search “ufo” and it looks for “airship” and “strange light”, the words papers printed then.'),
      h('li', {}, h('b', { text: 'Read it. ' }), 'Reads a scanned clipping, fixes the garbled text, decodes old slang and draws the places it mentions on the globe.'),
      h('li', {}, h('b', { text: 'Look closer. ' }), 'Dates an old photo or map from clues like clothes, cars and lettering.'),
      h('li', {}, h('b', { text: 'Rumor trail. ' }), 'After Trace reprints, shows how one story changed as it spread town to town.'),
      h('li', {}, h('b', { text: 'Guided tour. ' }), 'Walks you through a museum room, citing each piece by number.'),
      h('li', {}, h('b', { text: 'Investigate. ' }), 'Reads your case file, searches the archives on its own and writes a cited dossier.'))
  ];
  // key
  const keyBox = h('div', { class: 'keybox' });
  const paintKey = () => {
    if (AI.key) {
      const bal = h('div', { class: 'meta', text: `Key saved on this device, ending ${AI.key.slice(-4)}.` });
      keyBox.replaceChildren(bal, h('div', { class: 'row' },
        h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          bal.textContent = 'Checking with OpenRouter…';
          try {
            const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: 'Bearer ' + AI.key } });
            const d = await r.json();
            if (!r.ok) throw new Error(r.status === 401 ? 'OpenRouter didn\'t accept this key.' : (d.error && d.error.message) || 'error ' + r.status);
            const k = d.data || {};
            bal.textContent = `Key works. Used ${usd(k.usage || 0)} so far${k.limit != null ? `, ${usd(k.limit_remaining)} left on this key` : ''}${k.is_free_tier ? ' (free tier)' : ''}.`;
          } catch (e) { bal.textContent = e.message && !/fetch/i.test(e.message) ? e.message : 'Couldn\'t reach OpenRouter.'; }
        } }, 'Check the key'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => { AI.key = ''; store.set('ai.key', ''); paintKey(); toast('Key removed from this device'); } }, 'Forget the key')));
    } else {
      const inp = h('input', { type: 'password', placeholder: 'sk-or-…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'OpenRouter key' });
      const save = () => {
        const v = inp.value.trim();
        if (!/^sk-or-/.test(v)) { toast('OpenRouter keys start with sk-or-'); return; }
        AI.key = v; store.set('ai.key', v); paintKey(); toast('The Torchbearer is awake');
        aiLoadModels().then(paintModels).catch(() => {});
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
      keyBox.replaceChildren(
        h('div', { class: 'meta', text: 'Paste an OpenRouter key. It stays on this device and is only ever sent to OpenRouter.' }),
        h('div', { class: 'field', style: 'margin-top:8px' }, inp, h('button', { class: 'btn ai', type: 'button', onclick: save }, 'Save')),
        h('p', { class: 'note' }, 'No key yet? Make one at ', h('a', { href: 'https://openrouter.ai/keys', target: '_blank', rel: 'noopener', text: 'openrouter.ai/keys' }), '. Add a few dollars of credit, or pick a free model below.'));
    }
  };
  paintKey();
  kids.push(h('h3', { class: 'sec', text: 'Your key' }), keyBox);
  // model
  const modelBox = h('div');
  const paintModels = () => {
    const cur = aiModel();
    const presets = h('div', { class: 'pills' });
    for (const [k, name, note] of [['thrifty', 'Thrifty', 'fast, about a cent per reading'], ['sharp', 'Sharpest', 'best eyes, costs more'], ['free', 'Free', 'slower, daily limits']]) {
      const m = AI.models && aiPreset(k);
      presets.append(h('button', { class: 'pill ai' + (m && m.id === cur ? ' on' : ''), type: 'button', disabled: !m, title: note, text: name, onclick: () => { AI.model = m.id; store.set('ai.model', m.id); paintModels(); } }));
    }
    const sel = h('select', { 'aria-label': 'Model' });
    const opts = (AI.models || []).map(m => h('option', { value: m.id, text: `${m.name} · ${m.inUSD ? usd(m.inUSD) + '/M in' : 'free'}` }));
    if (!opts.some(o => o.value === cur)) opts.unshift(h('option', { value: cur, text: cur }));
    sel.append(...opts); sel.value = cur;
    sel.addEventListener('change', () => { AI.model = sel.value; store.set('ai.model', sel.value); paintModels(); });
    const custom = h('input', { type: 'text', placeholder: 'or type a model id', 'aria-label': 'Model id', spellcheck: 'false' });
    custom.addEventListener('change', () => { const v = custom.value.trim(); if (v) { AI.model = v; store.set('ai.model', v); paintModels(); } });
    modelBox.replaceChildren(presets,
      h('div', { class: 'field', style: 'margin-top:8px' }, sel),
      h('div', { class: 'field' }, custom),
      h('div', { class: 'meta', text: `Using ${cur}${AI.models ? '' : ' (loading the model list…)'}. Every model here can see pictures.` }));
  };
  paintModels();
  aiLoadModels().then(paintModels).catch(() => { const m = modelBox.querySelector('.meta'); if (m) m.textContent = `Using ${aiModel()}. The model list didn't load, so type a model id if you want another.`; });
  kids.push(h('h3', { class: 'sec', text: 'Model' }), modelBox);
  // era words + budget
  const era = h('button', { class: 'tog', type: 'button', style: '--c:var(--c-ai)', 'aria-pressed': String(AI.era), 'aria-label': 'Era words' });
  era.addEventListener('click', () => { AI.era = !AI.era; store.set('ai.era', AI.era); era.setAttribute('aria-pressed', String(AI.era)); });
  kids.push(h('div', { class: 'sw' }, h('div', { class: 'tx' }, h('div', { class: 'a', text: 'Era words' }), h('div', { class: 'b', text: 'Search in the words of the time. Works without a key from a built-in list; with a key the AI handles any word.' })), era));
  const cap = h('input', { type: 'number', min: '0', step: '0.5', value: String(AI.cap), inputmode: 'decimal', 'aria-label': 'Monthly limit in dollars' });
  cap.addEventListener('change', () => { AI.cap = Math.max(0, parseFloat(cap.value) || 0); store.set('ai.cap', AI.cap); toast(AI.cap ? `Limit set to ${usd(AI.cap)} a month` : 'No monthly limit'); });
  kids.push(h('h3', { class: 'sec', text: 'Spending' }),
    h('div', { class: 'stat' },
      h('div', {}, h('b', { text: usd(AI.spend.usd) }), h('span', { text: 'This month' })),
      h('div', {}, h('b', { text: String(AI.spend.calls) }), h('span', { text: 'Requests' })),
      h('div', {}, h('b', { text: usd(AI.spend.all) }), h('span', { text: 'All time' }))),
    h('div', { class: 'field', style: 'margin-top:10px;align-items:center' }, h('span', { class: 'meta', style: 'flex:none', text: 'Stop at $ a month' }), cap),
    h('p', { class: 'note', text: 'Readings are saved, so opening the same clipping again is free. Set the limit to 0 for no limit.' }),
    h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', text: `Clear ${Object.keys(AI.cache).length} saved readings`, onclick: e => { AI.cache = {}; store.set('ai.cache', {}); e.target.textContent = 'Cleared'; } })));
  openSheet('torch', kids);
}

/* ---------- era words ---------- */
// [modern words, [[period phrase, first year in common use, last year], …]]
const ERA_WORDS = [
  [/\b(ufos?|uaps?|flying saucers?|spaceships?|alien craft)\b/i, [['airship', 1880, 1915], ['strange light', 1800, 1963], ['mysterious light', 1800, 1963], ['flying saucer', 1947, 1963], ['fire ball', 1800, 1910]]],
  [/\b(aliens?|extraterrestrials?|martians?)\b/i, [['martians', 1890, 1963], ['inhabitants of mars', 1880, 1930], ['strange visitors', 1800, 1963], ['men from mars', 1900, 1963]]],
  [/\b(bigfoot|sasquatch|yeti|ape ?man|skunk ape)\b/i, [['wild man', 1800, 1930], ['hairy man', 1830, 1963], ['wild man of the woods', 1830, 1920], ['gorilla', 1860, 1963]]],
  [/\b(ghosts?|hauntings?|haunted|poltergeists?|paranormal|spirits?)\b/i, [['ghost', 1700, 1963], ['haunted house', 1800, 1963], ['apparition', 1700, 1963], ['spook', 1850, 1950], ['spirit rappings', 1848, 1900]]],
  [/\b(psychics?|mediums?|s[ée]ances?|clairvoyan\w*|spiritualis\w*)\b/i, [['spiritualist', 1848, 1930], ['seance', 1850, 1963], ['clairvoyant', 1800, 1950], ['table rapping', 1850, 1900]]],
  [/\b(sea monsters?|lake monsters?|nessie|cryptids?|monsters?)\b/i, [['sea serpent', 1700, 1963], ['strange creature', 1800, 1963], ['huge serpent', 1800, 1930], ['monster', 1700, 1963]]],
  [/\b(dinosaurs?|fossils?|prehistoric)\b/i, [['mastodon', 1800, 1930], ['antediluvian', 1800, 1900], ['fossil bones', 1800, 1963], ['monster bones', 1800, 1920]]],
  [/\b(giants?|giant skeletons?|nephilim)\b/i, [['giant skeleton', 1800, 1940], ['gigantic skeleton', 1800, 1930], ['race of giants', 1800, 1930]]],
  [/\b(missing persons?|disappear\w*|vanish\w*|missing)\b/i, [['mysterious disappearance', 1800, 1963], ['never been seen', 1800, 1963], ['strangely missing', 1850, 1950]]],
  [/\b(serial killers?|killing spree|psychopaths?|maniacs?)\b/i, [['fiend', 1800, 1950], ['monster in human form', 1830, 1930], ['murder mystery', 1880, 1963]]],
  [/\b(murders?|homicides?|killings?)\b/i, [['foul play', 1800, 1963], ['atrocious murder', 1800, 1930], ['shocking tragedy', 1830, 1940], ['murder', 1700, 1963]]],
  [/\b(robber(y|ies)|robbers?|heists?|muggings?|bandits?)\b/i, [['highwaymen', 1700, 1880], ['road agents', 1860, 1910], ['hold-up', 1890, 1963], ['daring robbery', 1830, 1940]]],
  [/\b(pandemics?|epidemics?|flu|influenza|covid|virus|outbreaks?)\b/i, [['la grippe', 1889, 1920], ['epidemic', 1800, 1963], ['spanish influenza', 1918, 1920], ['contagion', 1700, 1900]]],
  [/\b(cholera|plague|smallpox|yellow fever)\b/i, [['cholera', 1830, 1900], ['smallpox', 1700, 1950], ['yellow jack', 1820, 1910], ['pestilence', 1700, 1900]]],
  [/\b(tornado(es)?|twisters?)\b/i, [['cyclone', 1860, 1930], ['tornado', 1850, 1963], ['twister', 1890, 1963], ['terrible storm', 1800, 1963]]],
  [/\b(hurricanes?|storms?|blizzards?)\b/i, [['hurricane', 1800, 1963], ['gale', 1700, 1963], ['terrible storm', 1800, 1963], ['tempest', 1700, 1900]]],
  [/\b(earthquakes?|quakes?|seismic)\b/i, [['earthquake', 1700, 1963], ['shock of earthquake', 1800, 1930], ['temblor', 1900, 1963]]],
  [/\b(floods?|flooding)\b/i, [['freshet', 1700, 1920], ['inundation', 1750, 1930], ['high water', 1800, 1963], ['flood', 1700, 1963]]],
  [/\b(fires?|wildfires?|blazes?|arson)\b/i, [['conflagration', 1700, 1940], ['great fire', 1700, 1963], ['incendiary', 1800, 1940], ['firebug', 1880, 1963]]],
  [/\b(meteors?|meteorites?|asteroids?|shooting stars?)\b/i, [['meteor', 1800, 1963], ['aerolite', 1800, 1920], ['fire ball', 1800, 1920], ['meteoric stone', 1800, 1930]]],
  [/\b(cars?|automobiles?|driving)\b/i, [['horseless carriage', 1895, 1915], ['automobile', 1899, 1963], ['motor car', 1900, 1940]]],
  [/\b(planes?|airplanes?|aircraft|aviation|pilots?)\b/i, [['flying machine', 1880, 1915], ['aeroplane', 1908, 1940], ['aviator', 1908, 1963], ['air ship', 1890, 1915]]],
  [/\b(drugs?|addicts?|heroin|opioids?|overdoses?)\b/i, [['opium', 1800, 1940], ['laudanum', 1800, 1910], ['morphine fiend', 1880, 1930], ['dope fiend', 1900, 1950]]],
  [/\b(alcohol|drunk\w*|bootleg\w*|speakeas(y|ies))\b/i, [['bootlegger', 1920, 1933], ['blind tiger', 1880, 1930], ['moonshine', 1880, 1963], ['intoxicated', 1800, 1963]]],
  [/\b(treasures?|lost gold|buried money)\b/i, [['buried treasure', 1800, 1963], ['hidden gold', 1800, 1963], ['pot of gold', 1800, 1930], ['treasure trove', 1800, 1940]]],
  [/\b(witch\w*|occult|voodoo|curse[ds]?|black magic)\b/i, [['witchcraft', 1700, 1930], ['hoodoo', 1870, 1940], ['conjure', 1850, 1930], ['bewitched', 1700, 1930]]],
  [/\b(cults?|sects?)\b/i, [['strange sect', 1830, 1950], ['fanatics', 1800, 1950], ['religious frenzy', 1830, 1940]]],
  [/\b(hoax(es)?|fakes?|scams?|frauds?|con ?m[ae]n)\b/i, [['humbug', 1830, 1920], ['confidence man', 1849, 1940], ['bunco', 1875, 1930], ['hoax', 1800, 1963]]],
  [/\b(zombies?|buried alive|undead)\b/i, [['buried alive', 1800, 1940], ['premature burial', 1830, 1930], ['trance', 1850, 1930]]],
  [/\b(mermaids?)\b/i, [['mermaid', 1700, 1963], ['fish woman', 1800, 1900]]],
  [/\b(shipwrecks?|sinkings?)\b/i, [['foundered', 1700, 1940], ['lost at sea', 1700, 1963], ['wreck', 1700, 1963]]],
  [/\b(cave-?ins?|mining disasters?|mine explosions?)\b/i, [['mine disaster', 1850, 1963], ['explosion in the mine', 1850, 1940], ['entombed', 1850, 1940]]],
  [/\b(train wrecks?|train crash\w*|derail\w*)\b/i, [['railroad disaster', 1840, 1963], ['frightful collision', 1840, 1930], ['train wreck', 1870, 1963]]],
  [/\b(strikes?|protests?|riots?)\b/i, [['labor troubles', 1870, 1940], ['strikers', 1870, 1963], ['riot', 1700, 1963], ['mob', 1700, 1963]]]
];
function eraOffline(q, from, to) {
  const out = [];
  for (const [re, phrases] of ERA_WORDS) if (re.test(q)) for (const [p, a, b] of phrases) if (a <= to && b >= from && !out.includes(p)) out.push(p);
  return out.slice(0, 4);
}
// Shared by the museum and the custom newspaper topic.
async function eraTranslate(q, from, to, where) {
  const f = Math.max(from, 1700), t = Math.min(to, 1963);
  if (f > t) return { phrases: [], how: null };
  if (AI.key) {
    const ck = `era|${q.toLowerCase()}|${Math.floor(f / 10)}|${Math.floor(t / 10)}`;
    const hit = aiCacheGet(ck);
    if (hit) return { phrases: hit.phrases, why: hit.why, how: 'ai', cached: true };
    try {
      const r = await aiCall({ ms: 20000, maxTokens: 300,
        system: 'You turn a modern search into the exact words writers used in a given period, for full-text search of digitized old newspapers and books. Return {"phrases":[2 to 4 strings],"why":"one short sentence"}. Each phrase is 1 to 3 lowercase words that likely appear verbatim in print in that period. Include the modern word only if it was already in use then. No quotes, no operators.',
        text: `Modern search: ${q}\nPeriod: ${f} to ${t}${where ? '\nPlace: ' + where : ''}` });
      const phrases = strs(r.json.phrases).map(s => s.toLowerCase().replace(/["()]/g, '').slice(0, 40)).filter(s => s.length > 1).slice(0, 4);
      if (phrases.length) { aiCacheSet(ck, { phrases, why: String(r.json.why || '') }); return { phrases, why: String(r.json.why || ''), how: 'ai', cost: r.cost }; }
    } catch (e) { /* fall back to the built-in list */ }
  }
  const off = eraOffline(q, f, t);
  return { phrases: off, how: off.length ? 'list' : null };
}
async function eraPhrasesFor(q, from, to) {
  MU.era = null;
  q = String(q || '').trim();
  if (!AI.era || !q || q.includes('"') || q.split(/\s+/).length > 5) return null;
  if (MU.eraQ !== q.toLowerCase()) { MU.eraQ = q.toLowerCase(); MU.eraDrop = []; }
  const em = $('#muEra');
  if (AI.key && em) em.textContent += ' · finding the words of the time…';
  const r = await eraTranslate(q, from, to, MU.place && [MU.place.name, MU.place.state || MU.place.country].filter(Boolean).join(', '));
  if (!r.phrases.length) return null;
  const keep = r.phrases.filter(p => !MU.eraDrop.includes(p) && p.toLowerCase() !== q.toLowerCase());
  MU.era = { how: r.how, why: r.why, list: keep };
  return keep.length ? keep.concat([q]) : null;
}
function paintEraPhrases() {
  const em = $('#muEra'); if (em) em.textContent = em.textContent.replace(' · finding the words of the time…', '');
  const tp = $('#muTopics'); if (!tp || !MU.era || !MU.era.list.length) return;
  tp.prepend(h('div', { class: 'eraw' },
    h('span', { class: 'meta', text: 'Also searching as ' }),
    MU.era.list.map(p => h('button', { class: 'pill ai on', type: 'button', title: 'Leave this phrase out', 'aria-label': `Leave out ${p}`, onclick: () => { MU.eraDrop.push(p); loadWing(); } }, p, h('span', { 'aria-hidden': 'true', text: ' ✕' }))),
    h('span', { class: 'meta', text: MU.era.how === 'ai' ? ' · era words by the Torchbearer' : ' · era words' })));
}

/* ---------- the museum: era toggle + guided tour ---------- */
function aiMuseumTools() {
  const era = h('button', { class: 'pill ai' + (AI.era ? ' on' : ''), type: 'button', 'aria-pressed': String(AI.era), title: 'Search in the words of the time' }, ico('quill'), 'Era words');
  era.addEventListener('click', () => { AI.era = !AI.era; store.set('ai.era', AI.era); era.classList.toggle('on', AI.era); era.setAttribute('aria-pressed', String(AI.era)); if (MU.q) loadWing(); });
  return h('div', { class: 'pills ai-tools' }, era, h('button', { class: 'pill ai', type: 'button', onclick: aiTour }, ico('tour'), 'Guided tour'));
}
function muVisible() {
  const seen = new Set();
  return MU.items.filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return x.L === 'maps' || muIn(x.year); })
    .sort((a, b) => (a.year ?? 1e9) - (b.year ?? 1e9));
}
async function aiTour() {
  const body = $('#muBody'); if (!body) return;
  const old = $('#aiTour'); if (old) old.remove();
  if (!AI.key) { body.prepend(h('div', { id: 'aiTour' }, aiNudge())); return; }
  const items = muVisible().slice(0, 40);
  if (items.length < 3) { toast('Let the rooms fill up first, then ask for a tour'); return; }
  const w = WINGS.find(x => x.k === MU.wing);
  items.forEach((it, i) => { it._n = i + 1; });
  paintRooms(w, true);
  const box = aiBox('Guided tour', 'tour'); box.el.id = 'aiTour';
  body.prepend(box.el); box.el.scrollIntoView({ block: 'start' });
  box.think('The curator is walking the rooms…');
  const r0 = muRange();
  const lines = items.map(it => `[${it._n}] ${it.year != null ? fmtYear(it.year) : 'undated'} · ${kindName(it.L)} · ${cut(it.headline || it.title || it.name, 120)}${it.city ? ' · ' + it.city + (it.state ? ', ' + it.state : '') : it.place ? ' · ' + it.place : ''}${it.excerpt ? ' · text: "' + cut(unmark(it.excerpt), 240) + '"' : it.desc ? ' · ' + cut(it.desc, 200) : ''}`);
  const my = MU.seq;
  try {
    const r = await aiCall({ maxTokens: 1600,
      system: 'You are a museum curator walking one visitor through the archive items listed. Return {"title":"3 to 7 evocative words","intro":"1 to 2 sentences","stops":[{"refs":[item numbers],"text":"2 to 3 sentences: what to notice, how the items connect, why it matters"}],"mysteries":["1 to 3 open questions these items raise"],"nextSearches":["2 to 4 short search words, in the wording of the period"]}. 4 to 7 stops, usually in time order. Use only what the list says plus well known history. Cite items only by their numbers.',
      text: `The museum of ${MU.place.name}${MU.place.state ? ', ' + MU.place.state : ''}${MU.place.country ? ', ' + MU.place.country : ''}. Wing: ${w.name}. Dates: ${fmtYear(r0.from)} to ${fmtYear(r0.to)}.${MU.q ? ' Visitor is looking for: ' + MU.q + '.' : ''}\nItems:\n${lines.join('\n')}` });
    if (MU.seq !== my || !box.el.isConnected) return;
    const j = r.json; box.cost(r.cost);
    const open = ref => {
      const n = parseInt(ref.replace(/\D/g, ''), 10);
      const card = document.querySelector(`#muRooms .card[data-n="${n}"]`);
      const it = items.find(x => x._n === n);
      if (card) { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); card.classList.add('flash'); setTimeout(() => card.classList.remove('flash'), 1800); }
      else if (it) (it.isRecord ? openRecord(it.rec) : openItem(it));
    };
    box.body.replaceChildren(
      h('h5', { text: j.title || 'A walk through the rooms' }),
      j.intro ? h('p', { text: j.intro }) : null,
      ...(Array.isArray(j.stops) ? j.stops : []).map((s, i) => h('div', { class: 'stop' }, h('em', { text: String(i + 1).padStart(2, '0') }), citeLine('p', s.text, s.refs, open))),
      strs(j.mysteries).length ? h('h6', { text: 'Loose threads' }) : null, list(strs(j.mysteries), m => h('li', { text: m })),
      strs(j.nextSearches).length ? h('h6', { text: 'Look for next' }) : null,
      h('div', { class: 'tags' }, strs(j.nextSearches).map(q => h('button', { class: 'tag', type: 'button', text: q, onclick: () => { const inp = $('#panel .ph-tools input'); if (inp) inp.value = q; MU.q = q; loadWing(); } }))),
      h('p', { class: 'warn', text: 'Written by AI from the items above. The numbers open the pieces it means, so you can check.' }));
  } catch (e) { box.fail(e); }
}

/* ---------- single items: Read it / Look closer ---------- */
function aiItemActions(it) {
  const isText = it.L === 'papers' || it.L === 'papers-eu' || (it.kind === 'text' && it.excerpt);
  const hasImg = !!(it.large || it.thumb || it.clip);
  if (!isText && !hasImg) return null;
  if (!isText && (it.kind === 'text' || it.L === 'library')) return null;
  const out = h('div');
  const btn = isText
    ? h('button', { class: 'btn ai', type: 'button', onclick: () => aiRead(it, out) }, ico('read'), 'Read it')
    : h('button', { class: 'btn ai', type: 'button', onclick: () => aiLook(it, out) }, ico('eye'), it.L === 'maps' || it.L === 'maps-scan' ? 'Read this map' : 'Look closer');
  const wrap = h('div', { class: 'ai-act' }, h('div', { class: 'row' }, btn), out);
  if (aiCacheGet((isText ? 'read|' : 'look|') + it.id)) setTimeout(() => btn.click(), 0);
  return wrap;
}
function aiRecordActions(item) {
  const out = h('div');
  return h('div', { class: 'ai-act' }, h('div', { class: 'row' }, h('button', { class: 'btn ai', type: 'button', onclick: () => aiBrief(item, out) }, ico('flame'), 'Brief me')), out);
}
const itemWhere = it => it.L === 'papers' ? [it.holder, it.city && `${it.city}, ${it.state}`].filter(Boolean).join(', ') : [it.place, it.holder].filter(Boolean).join(', ');

async function aiRead(it, out) {
  if (!AI.key) { out.replaceChildren(aiNudge()); return; }
  const ck = 'read|' + it.id;
  const box = aiBox('The Torchbearer reads', 'read'); out.replaceChildren(box.el);
  let j = aiCacheGet(ck), cached = !!j;
  if (!j) {
    box.think('Reading the page…');
    try {
      if (it.L === 'papers') await enrichCA(it);
      const img = await aiImage(it.clipLarge || it.large || it.clip || it.thumb, 1800);
      const r = await aiCall({ images: [img], maxTokens: 1800,
        system: 'You read old documents for a curious reader. The image is a scanned newspaper clipping or old page; the machine-read text is only a hint and may be garbled or from a nearby column. Return {"headline":"the article\'s own headline if visible, else a short title","transcript":"the article as printed, machine-reading errors fixed, original spelling and wording kept, at most 350 words, … where you cannot read","plain":"2 to 3 sentences on what happened, in plain modern English","oddWords":[{"word":"","meaning":""}],"people":["names"],"places":[{"name":"Town, State or Country","why":"few words"}],"dateClues":"one sentence or empty","strangeness":0,"strangeWhy":"one sentence","followUps":["2 to 3 short phrases, in the wording of the period, to search other papers for"]}. oddWords: up to 5 old words, slang or references a modern reader would miss. places: up to 5 real places the story is about. strangeness: 0 ordinary to 5 truly unexplained. Never invent text you cannot see.',
        text: `${it.title || 'Old page'}. ${it.dateText || (it.year != null ? fmtYear(it.year) : '')}. ${itemWhere(it)}.\nMachine-read text near the match: "${cut(unmark(it.excerpt || it.desc || ''), 900)}"` });
      j = r.json; box.cost(r.cost); aiCacheSet(ck, j);
    } catch (e) { box.fail(e); return; }
  }
  if (cached) box.cost(0, true);
  const places = (Array.isArray(j.places) ? j.places : []).map(p => typeof p === 'string' ? { name: p } : p).filter(p => p && p.name).slice(0, 6);
  const sv = h('button', { class: 'btn sm', type: 'button', onclick: () => aiSaveNote(it, `Torchbearer read it: ${j.plain || ''}`) }, ico('plus'), 'Save reading to case file');
  box.body.replaceChildren(
    h('h5', { text: j.headline || it.title || 'The article' }),
    j.plain ? h('p', { text: j.plain }) : null,
    j.transcript ? h('h6', { text: 'The text, cleaned up' }) : null,
    j.transcript ? h('div', { class: 'tr', text: j.transcript }) : null,
    Array.isArray(j.oddWords) && j.oddWords.length ? h('h6', { text: 'Words of the time' }) : null,
    list(j.oddWords, o => h('li', {}, h('b', { text: (o && o.word) || '' }), (o && o.meaning) || '')),
    h('h6', { text: 'How strange' }), meter(j.strangeness), j.strangeWhy ? h('p', { text: j.strangeWhy }) : null,
    strs(j.people).length ? h('h6', { text: 'People' }) : null,
    strs(j.people).length ? h('div', { class: 'tags' }, strs(j.people).map(p => h('span', { class: 'tag', text: p }))) : null,
    places.length ? h('h6', { text: 'Places in the story' }) : null,
    places.length ? h('div', { class: 'tags' }, places.map(p => h('button', { class: 'tag', type: 'button', title: p.why || '', text: p.name, onclick: () => aiGoPlace(p.name, it) }))) : null,
    places.length && map ? h('div', { class: 'row' }, h('button', { class: 'btn ai sm', type: 'button', onclick: () => aiStoryThread(it, places) }, ico('route'), 'Draw the story on the globe')) : null,
    strs(j.followUps).length ? h('h6', { text: 'Search other papers for' }) : null,
    strs(j.followUps).length ? h('div', { class: 'tags' }, strs(j.followUps).map(q => h('button', { class: 'tag', type: 'button', text: q, onclick: () => aiSearchPapers(q, it.year, it) }))) : null,
    j.dateClues ? h('p', { class: 'meta', text: j.dateClues }) : null,
    h('div', { class: 'row' }, sv),
    h('p', { class: 'warn', text: 'Read by AI from the scan. Check the original before you quote it.' }));
}

async function aiLook(it, out) {
  if (!AI.key) { out.replaceChildren(aiNudge()); return; }
  const ck = 'look|' + it.id;
  const isMap = it.L === 'maps' || it.L === 'maps-scan';
  const box = aiBox(isMap ? 'The Torchbearer reads the map' : 'The Torchbearer looks closer', 'eye'); out.replaceChildren(box.el);
  let j = aiCacheGet(ck), cached = !!j;
  if (!j) {
    box.think(isMap ? 'Studying the map…' : 'Studying the picture…');
    try {
      const img = await aiImage(it.large || it.thumb, 1600);
      const r = await aiCall({ images: [img], maxTokens: 1400,
        system: `You are a sharp-eyed archivist studying an old ${isMap ? 'map' : 'photograph, drawing or print'}. Return {"what":"1 to 2 sentences on what it shows","dateGuess":{"from":year,"to":year,"confidence":"low|medium|high"},"clues":[{"clue":"what you see","says":"what it suggests about the date"}],"dateVerdict":"one sentence on whether the clues fit the catalog date, if one is given","textSeen":["legible words, signs or labels"],"details":["up to 4 easy-to-miss details worth noticing"],"places":[{"name":"real place, Town, State or Country","why":"few words"}],"questions":["1 to 2 open questions"]}. Up to 5 clues${isMap ? ' (lettering, place names, borders, railroads, printing style)' : ' (clothing, hair, vehicles, signs, building styles, photo process)'}. If you are unsure, say so.`,
        text: `Catalog title: ${it.title || 'untitled'}. Catalog date: ${it.year != null ? fmtYear(it.year) : 'none'}. ${itemWhere(it)}. ${cut(it.desc || '', 400)}` });
      j = r.json; box.cost(r.cost); aiCacheSet(ck, j);
    } catch (e) { box.fail(e); return; }
  }
  if (cached) box.cost(0, true);
  const dg = j.dateGuess || {};
  const range = dg.from != null ? (dg.to != null && dg.to !== dg.from ? `${fmtYear(+dg.from)} to ${fmtYear(+dg.to)}` : fmtYear(+dg.from)) : '';
  const places = (Array.isArray(j.places) ? j.places : []).map(p => typeof p === 'string' ? { name: p } : p).filter(p => p && p.name).slice(0, 5);
  box.body.replaceChildren(
    range ? h('h5', { text: `Probably ${range}` }) : null,
    range ? h('div', { class: 'meta', text: `${dg.confidence || 'some'} confidence${it.year != null ? ` · catalog says ${fmtYear(it.year)}` : ''}` }) : null,
    j.what ? h('p', { text: j.what }) : null,
    j.dateVerdict ? h('p', { text: j.dateVerdict }) : null,
    Array.isArray(j.clues) && j.clues.length ? h('h6', { text: 'Clues to the date' }) : null,
    list(j.clues, c => h('li', {}, h('b', { text: (c && c.clue) || '' }), (c && c.says) || '')),
    strs(j.details).length ? h('h6', { text: 'Easy to miss' }) : null, list(strs(j.details), d => h('li', { text: d })),
    strs(j.textSeen).length ? h('h6', { text: 'Words in the picture' }) : null,
    strs(j.textSeen).length ? h('div', { class: 'tags' }, strs(j.textSeen).slice(0, 12).map(t => h('span', { class: 'tag', text: t }))) : null,
    places.length ? h('h6', { text: 'Places' }) : null,
    places.length ? h('div', { class: 'tags' }, places.map(p => h('button', { class: 'tag', type: 'button', title: p.why || '', text: p.name, onclick: () => aiGoPlace(p.name, it) }))) : null,
    strs(j.questions).length ? h('h6', { text: 'Open questions' }) : null, list(strs(j.questions), q => h('li', { text: q })),
    h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => aiSaveNote(it, `Torchbearer: ${range ? 'probably ' + range + '. ' : ''}${j.what || ''}`) }, ico('plus'), 'Save to case file')),
    h('p', { class: 'warn', text: 'A guess by AI from what is visible. Treat the date as a lead, not a fact.' }));
}

async function aiBrief(item, out) {
  if (!AI.key) { out.replaceChildren(aiNudge()); return; }
  const ck = 'brief|' + item.id;
  const box = aiBox('Briefing', 'flame'); out.replaceChildren(box.el);
  let j = aiCacheGet(ck), cached = !!j;
  if (!j) {
    box.think('Gathering what is known…');
    try {
      const r = await aiCall({ maxTokens: 900,
        system: 'Brief a curious researcher on this historical place, event or strange case before they dig into old newspapers and books. Return {"brief":"3 to 4 sentences: what is known, when, and what is disputed","periodWords":["3 to 4 short phrases newspapers of the time would have printed about it"],"lookFor":"one sentence on what evidence would settle it","questions":["2 to 3 open questions"]}. Separate legend from documented fact.',
        text: `${item.title} (${item.year != null ? fmtYear(item.year) : 'date unknown'}). ${[item.kind, item.place].filter(Boolean).join(', ')}. ${cut(item.desc || '', 700)}` });
      j = r.json; box.cost(r.cost); aiCacheSet(ck, j);
    } catch (e) { box.fail(e); return; }
  }
  if (cached) box.cost(0, true);
  box.body.replaceChildren(
    j.brief ? h('p', { text: j.brief }) : null,
    strs(j.periodWords).length ? h('h6', { text: 'Search the papers for' }) : null,
    h('div', { class: 'tags' }, strs(j.periodWords).map(q => h('button', { class: 'tag', type: 'button', text: q, onclick: () => { closeSheet(); openMuseumAt(item.lat, item.lon, { wing: 'papers', q: `"${q.replace(/"/g, '')}"`, years: item.year != null ? [Math.max(item.year - 3, -10000), Math.min(item.year + 12, 1963)] : null, nationwide: true, anywhere: true }); } }))),
    j.lookFor ? h('p', { class: 'meta', text: j.lookFor }) : null,
    strs(j.questions).length ? h('h6', { text: 'Open questions' }) : null, list(strs(j.questions), q => h('li', { text: q })),
    h('p', { class: 'warn', text: 'Written by AI. Use it as a starting point and check the sources.' }));
}

function aiSaveNote(it, text) {
  let s = S.saved.find(x => x.id === it.id);
  if (!s) { s = slim(it); S.saved.unshift(s); }
  if (!(s.note || '').includes(text)) s.note = ((s.note ? s.note + '\n\n' : '') + text).trim();
  store.set('saved', S.saved); paintSaved(); toast('Saved to your case file with the reading');
}
async function aiSearchPapers(q, year, it) {
  closeSheet();
  let pl = MU.place && !$('#panel').hidden ? MU.place : null;
  if (!pl && it && it.lat != null) pl = await placeAt(it.lat, it.lon, 10).catch(() => null);
  if (!pl) pl = { name: 'Every state', state: '', country: 'United States', cc: 'us', lat: 39.8, lon: -98.6 };
  openMuseum(Object.assign({}, pl), { wing: 'papers', q: `"${String(q).replace(/"/g, '')}"`, years: year != null ? [year - 2, Math.min(year + 6, 1963)] : null, nationwide: true, anywhere: true });
}

/* places mentioned in a story: find them, then fly there or draw them on the globe */
async function aiGeocode(name, near) {
  const [n, ...rest] = String(name).split(',').map(s => s.trim());
  const hint = rest.join(' ').toLowerCase();
  const d = await getJSON('https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({ name: n, count: '10', language: 'en', format: 'json' }), { ms: 10000 });
  const res = d.results || [];
  const fits = r => hint && [r.admin1, r.country, r.country_code].filter(Boolean).some(x => hint.includes(String(x).toLowerCase()) || String(x).toLowerCase().includes(hint));
  const hit = res.find(fits) || (near && near.state ? res.find(r => r.country_code === 'US') : null) || res[0];
  return hit ? { name: n, lat: hit.latitude, lon: hit.longitude, admin1: hit.admin1 || '', country: hit.country || '', cc: (hit.country_code || '').toLowerCase() } : null;
}
async function aiGoPlace(name, it) {
  toast('Finding ' + name + '…', 1500);
  try {
    const g = await aiGeocode(name, it);
    if (!g) { toast('Couldn\'t find ' + name + ' on the map'); return; }
    closeSheet();
    if (map) goTo(g.lat, g.lon, 12);
    openMuseum({ name: g.name, state: g.admin1, country: g.country, cc: g.cc, lat: g.lat, lon: g.lon }, { years: it && it.year != null ? [it.year - 10, Math.min(it.year + 10, 1963)] : null });
  } catch (e) { toast('Place search ' + errText(e)); }
}
const THREAD = { markers: [] };
function clearThread() {
  THREAD.markers.forEach(m => m.remove()); THREAD.markers = [];
  if (map && map.getSource && map.getSource('aiThread')) map.getSource('aiThread').setData({ type: 'FeatureCollection', features: [] });
}
function threadData(lines) { return { type: 'FeatureCollection', features: lines.map(([a, b]) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] } })) }; }
function threadLayer(data) {
  if (!map) return;
  if (map.getSource('aiThread')) { map.getSource('aiThread').setData(data); return; }
  map.addSource('aiThread', { type: 'geojson', data });
  map.addLayer({ id: 'aiThread', type: 'line', source: 'aiThread', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffd08a', 'line-width': 1.8, 'line-opacity': 0.9, 'line-dasharray': [1.5, 1.5] } });
}
function threadTag(p, text) {
  const m = new maplibregl.Marker({ element: h('div', { class: 'thread-tag', text }), anchor: 'bottom', offset: [0, -6] }).setLngLat([p.lon, p.lat]).addTo(map);
  THREAD.markers.push(m);
}
function fitTo(pts) {
  if (!map || !pts.length) return;
  const lons = pts.map(p => p.lon), lats = pts.map(p => p.lat);
  if (pts.length === 1) goTo(pts[0].lat, pts[0].lon, 9);
  else map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 70, maxZoom: 8.5, duration: 1400 });
}
async function aiStoryThread(it, places) {
  if (!map) return;
  toast('Placing the story on the globe…', 2500);
  const found = (await Promise.all(places.map(p => aiGeocode(p.name, it).catch(() => null)))).filter(Boolean);
  if (!found.length) { toast('Couldn\'t place those names on the map'); return; }
  let origin = it.lat != null ? { lat: it.lat, lon: it.lon, name: it.city || 'printed here' } : null;
  if (!origin && it.city) { const ll = await geocodeCity(it.city, it.state || ''); if (ll) origin = { lat: ll[0], lon: ll[1], name: it.city }; }
  closeSheet(); closePanel(); clearThread();
  try {
    threadLayer(threadData(origin ? found.map(p => [origin, p]) : []));
    if (origin) threadTag(origin, `Printed in ${origin.name}`);
    for (const p of found) threadTag(p, p.name);
    fitTo(origin ? found.concat([origin]) : found);
    toast(`The story reaches ${found.length} place${found.length === 1 ? '' : 's'}. Search a place or tap the globe button to move on.`, 5000);
  } catch (e) { toast('The globe couldn\'t draw that'); }
}

/* ---------- rumor trail: how a reprinted story spread and changed ---------- */
function openRumorTrail(it, items, q) {
  const seen = new Set();
  const all = items.filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true; })
    .sort((a, b) => String(a.date || a.year).localeCompare(String(b.date || b.year)));
  const towns = new Set(all.map(x => `${x.city}|${x.state}`)).size;
  const firstOne = all[0];
  const out = h('div');
  const rows = h('div', { class: 'list' }, all.map((x, i) => h('button', { class: 'li', type: 'button', onclick: () => openItem(x) },
    h('div', { class: 'ph', style: `--c:${LAYERS.papers.c}` }, h('span', { style: 'font:500 11px var(--mono)', text: String(i + 1) })),
    h('div', { class: 'tx' }, h('div', { class: 'a', text: x.holder || x.title }), h('div', { class: 'b', text: [x.dateText, x.city && `${x.city}, ${x.state}`].filter(Boolean).join(' · ') + (x === it ? ' · the page you opened' : '') })))));
  const actions = h('div', { class: 'row' },
    map ? h('button', { class: 'btn pri', type: 'button', onclick: () => replaySpread(all) }, ico('play'), 'Replay the spread') : null,
    all.length > 1 ? h('button', { class: 'btn ai', type: 'button', onclick: () => aiRumor(all, q, out) }, ico('route'), 'How the story changed') : null);
  openSheet('rumor',
    h('div', { class: 'kick', style: `--c:${LAYERS.papers.c}` }, ico('trace'), 'Rumor trail'),
    h('div', { class: 'ttl', text: `“${q}”` }),
    h('div', { class: 'meta', text: `${all.length} page${all.length === 1 ? '' : 's'} in ${towns} town${towns === 1 ? '' : 's'} printed these exact words. ${firstOne ? `The earliest found: ${firstOne.holder || 'a paper'}${firstOne.city ? ', ' + firstOne.city : ''}, ${firstOne.dateText || fmtYear(firstOne.year)}.` : ''}` }),
    actions, out, h('h3', { class: 'sec', text: 'In the order they were printed' }), rows,
    h('p', { class: 'note', text: 'Papers copied each other word for word, so the same six words show how far one story travelled. Only digitized papers are searched, so the true first printing may be missing.' }));
}
async function replaySpread(all) {
  const pts = all.filter(x => x.lat != null);
  if (!map || pts.length < 1) { toast('These towns aren\'t on the map yet'); return; }
  closeSheet(); closePanel(); clearThread();
  const o = pts[0], lines = [];
  fitTo(pts);
  await sleep(1500);
  try {
    threadLayer(threadData([]));
    threadTag(o, `1 · ${o.city} · ${o.dateText || fmtYear(o.year)}`);
    const towns = new Set([`${o.city}|${o.state}`]);
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i]; const k = `${p.city}|${p.state}`;
      if (towns.has(k)) continue; towns.add(k);
      await sleep(650);
      lines.push([o, p]); threadLayer(threadData(lines));
      threadTag(p, `${towns.size} · ${p.city} · ${(p.dateText || '').replace(/, page \d+$/, '')}`);
    }
    toast(`Spread to ${towns.size} towns from ${o.city}`, 4000);
  } catch (e) { toast('The globe couldn\'t draw that'); }
}
async function aiRumor(all, q, out) {
  if (!AI.key) { out.replaceChildren(aiNudge()); return; }
  const n = all.length;
  const idx = [...new Set([0, Math.floor(n / 4), Math.floor(n / 2), Math.floor(3 * n / 4), n - 1])].filter(i => i < n).slice(0, 5);
  const pick = idx.map(i => all[i]);
  const ck = 'rumor|' + pick.map(x => x.id).join(',');
  const box = aiBox('How the story changed', 'route'); out.replaceChildren(box.el);
  const open = ref => { const x = pick[parseInt(ref.replace(/\D/g, ''), 10) - 1]; if (x) openItem(x); };
  let j = aiCacheGet(ck), cached = !!j;
  if (!j) {
    box.think(`Reading ${pick.length} printings side by side…`);
    try {
      await Promise.all(pick.map(x => enrichCA(x)));
      const imgs = await Promise.all(pick.map(x => aiImage(x.clipLarge || x.clip || x.large, 1100)));
      const lines = pick.map((x, i) => `[${i + 1}] ${x.dateText || fmtYear(x.year)} · ${x.holder || 'a paper'} · ${x.city}, ${x.state} · machine-read text: "${cut(unmark(x.excerpt || ''), 500)}"`);
      const r = await aiCall({ images: imgs, maxTokens: 1500,
        system: 'These are printings of one story that newspapers copied from each other, in date order. Images are in the same order as the numbered list; machine-read text may be garbled. Compare them. Return {"kernel":"what every version agrees on, 1 to 2 sentences","origin":{"ref":number,"why":"one sentence on which looks like the source and why"},"changes":[{"ref":number,"change":"what this printing added, cut, twisted or localized compared with the earlier ones"}],"drift":"2 to 3 sentences on how the story mutated as it travelled","verdict":"one sentence: does it read as news, rumor, hoax or filler, and why"}. Refer to printings only by number.',
        text: `The shared wording: "${q}"\nPrintings:\n${lines.join('\n')}` });
      j = r.json; box.cost(r.cost); aiCacheSet(ck, j);
    } catch (e) { box.fail(e); return; }
  }
  if (cached) box.cost(0, true);
  box.body.replaceChildren(
    j.kernel ? h('h6', { text: 'What every version says' }) : null, j.kernel ? h('p', { text: j.kernel }) : null,
    j.origin && j.origin.why ? h('h6', { text: 'Likely source' }) : null,
    j.origin && j.origin.why ? citeLine('p', j.origin.why, j.origin.ref != null ? [j.origin.ref] : [], open) : null,
    Array.isArray(j.changes) && j.changes.length ? h('h6', { text: 'What changed along the way' }) : null,
    list(j.changes, c => citeLine('li', c && c.change, c && c.ref != null ? [c.ref] : [], open)),
    j.drift ? h('p', { text: j.drift }) : null,
    j.verdict ? h('h6', { text: 'Verdict' }) : null, j.verdict ? h('p', { text: j.verdict }) : null,
    h('p', { class: 'meta', text: `Compared ${pick.map((x, i) => `${i + 1}: ${x.city}`).join(', ')}.` }),
    h('p', { class: 'warn', text: 'Compared by AI from the scans. The numbers open each printing so you can check.' }));
}

/* ---------- the investigator: case file to cited dossier ---------- */
function aiCaseTools() {
  return h('button', { class: 'btn ai', type: 'button', onclick: aiInvestigate }, ico('spark'), 'Investigate');
}
function aiDossierBox() {
  const wrap = h('div', { id: 'aiDossier', class: 'ph-body', style: 'flex:none;padding-bottom:0' });
  const last = store.get('ai.dossiers', [])[0];
  if (last) wrap.append(renderDossier(last, true));
  return wrap;
}
async function aiInvestigate() {
  const wrap = $('#aiDossier'); if (!wrap) return;
  if (!S.saved.length) { toast('Save a few finds to your case file first'); return; }
  if (!AI.key) { wrap.replaceChildren(aiNudge()); return; }
  const box = aiBox('Investigation', 'spark'); wrap.replaceChildren(box.el);
  const log = h('ul', { class: 'log' });
  const step = (t, bad) => { const prev = log.querySelector('li.now'); if (prev) prev.classList.remove('now'); const li = h('li', { class: bad ? 'bad' : 'now', text: t }); log.append(li); return li; };
  box.body.replaceChildren(log);
  let spent = 0;
  const cases = S.saved.slice(0, 24).map((s, i) => Object.assign({}, s, { ref: 'C' + (i + 1) }));
  const caseLines = cases.map(s => `[${s.ref}] ${s.year != null ? fmtYear(s.year) : 'undated'} · ${kindName(s.L)} · ${cut(s.title || s.name, 120)} · ${[s.dateText, s.city ? s.city + ', ' + s.state : s.place].filter(Boolean).join(' · ')}${s.excerpt ? ' · text: "' + cut(unmark(s.excerpt), 260) + '"' : s.desc ? ' · ' + cut(s.desc, 220) : ''}${s.note ? ' · researcher\'s note: ' + cut(s.note, 260) : ''}`);
  try {
    step(`Reading your case file (${cases.length} items)`);
    const plan = await aiCall({ maxTokens: 700,
      system: 'You are a methodical archive investigator. Read the case file and plan searches of digitized US newspapers 1770 to 1963 (exact-phrase full-text search). Return {"focus":"one sentence on what ties these items together or what question to answer","searches":[{"q":"a 1 to 3 word phrase in the wording of the period","from":year,"to":year,"why":"few words"}]}. Up to 4 searches, each likely to find NEW evidence: other accounts, follow-ups, denials, the same people or places.',
      text: `Case file:\n${caseLines.join('\n')}` });
    spent += plan.cost;
    const focus = String(plan.json.focus || '');
    const searches = (Array.isArray(plan.json.searches) ? plan.json.searches : []).filter(s => s && s.q).slice(0, 4);
    if (focus) step('Focus: ' + focus);
    const ev = new Map(); const savedIds = new Set(S.saved.map(s => s.id));
    for (const s of searches) {
      const q = String(s.q).replace(/"/g, '').trim();
      const ys = cases.map(c => c.year).filter(y => y != null);
      const from = Number.isFinite(+s.from) ? +s.from : (ys.length ? Math.min(...ys) - 2 : 1800);
      const to = Number.isFinite(+s.to) ? +s.to : (ys.length ? Math.max(...ys) + 5 : 1963);
      const li = step(`Searching every state's papers for “${q}”, ${fmtYear(from)} to ${fmtYear(to)}…`);
      try {
        const r = await caSearch({ q: q.includes(' ') ? `"${q}"` : q, from, to, c: 8 });
        const fresh = r.items.filter(x => !savedIds.has(x.id) && !ev.has(x.id));
        fresh.slice(0, 4).forEach(x => ev.set(x.id, x));
        li.textContent = `“${q}”: ${r.total ? fmtN(r.total) + ' pages, kept ' + Math.min(4, fresh.length) : r.skip || 'nothing found'}`;
      } catch (e) { li.textContent = `“${q}”: ${errText(e)}`; li.classList.add('bad'); }
    }
    const evidence = [...ev.values()].slice(0, 12);
    if (evidence.length) {
      step(`Pulling the passages from ${evidence.length} pages…`);
      await Promise.all(evidence.map(x => Promise.race([enrichCA(x), sleep(35000)])));
    }
    evidence.forEach((x, i) => { x.ref = 'E' + (i + 1); });
    step('Weighing the evidence and writing the dossier…');
    const evLines = evidence.map(x => `[${x.ref}] ${x.dateText || fmtYear(x.year)} · ${x.holder || 'newspaper'} · ${x.city}, ${x.state} · text: "${cut(unmark(x.excerpt || ''), 420)}"`);
    const r2 = await aiCall({ maxTokens: 2200,
      system: 'Write an investigator\'s dossier from the case file (C numbers) and newly found newspaper evidence (E numbers; machine-read text may be garbled). Return {"headline":"5 to 10 words","summary":"2 to 3 sentences","timeline":[{"when":"date or year","what":"one sentence","refs":["C1","E2"]}],"theory":"the most likely explanation in 2 to 4 sentences, citing refs like [E2]","confidence":"low|medium|high","contradictions":["where sources disagree, with refs like [C1]"],"leads":[{"text":"a concrete next step","refs":[]}],"nextSearches":["2 to 4 period phrases"]}. Cite every claim with refs. If the evidence is thin or unrelated, say so plainly; do not stretch.',
      text: `Focus: ${focus}\n\nCase file:\n${caseLines.join('\n')}\n\nNew evidence:\n${evLines.join('\n') || '(none found)'}` });
    spent += r2.cost;
    const dossier = { t: Date.now(), cost: spent, json: r2.json, cases: cases.map(c => ({ id: c.id, ref: c.ref })), evidence: evidence.map(x => Object.assign(slim(x), { ref: x.ref, excerpt: x.excerpt || '', clip: x.clip || '', date: x.date || '' })) };
    const all = store.get('ai.dossiers', []); all.unshift(dossier); store.set('ai.dossiers', all.slice(0, 3));
    wrap.replaceChildren(renderDossier(dossier, false));
  } catch (e) { step(e.message || 'Something went wrong', true); box.cost(spent); }
}
function renderDossier(d, folded) {
  const j = d.json || {};
  const byRef = new Map();
  for (const c of d.cases || []) { const s = S.saved.find(x => x.id === c.id); if (s) byRef.set(c.ref, s); }
  for (const e of d.evidence || []) byRef.set(e.ref, e);
  const open = ref => { const x = byRef.get(ref); if (x) openItem(x); else toast('That item is no longer in your case file'); };
  const box = aiBox(`Dossier · ${new Date(d.t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`, 'spark');
  box.cost(d.cost);
  const detail = h('div', { hidden: folded },
    Array.isArray(j.timeline) && j.timeline.length ? h('h6', { text: 'Timeline' }) : null,
    list(j.timeline, t => citeLine('li', `${t && t.when ? t.when + ': ' : ''}${(t && t.what) || ''}`, t && t.refs, open)),
    j.theory ? h('h6', { text: `Most likely · ${j.confidence || 'unknown'} confidence` }) : null,
    j.theory ? citeLine('p', j.theory, [], open) : null,
    strs(j.contradictions).length ? h('h6', { text: 'Where sources disagree' }) : null,
    list(strs(j.contradictions), c => citeLine('li', c, [], open)),
    Array.isArray(j.leads) && j.leads.length ? h('h6', { text: 'Leads' }) : null,
    list(j.leads, l => citeLine('li', typeof l === 'string' ? l : l && l.text, l && l.refs, open)),
    (d.evidence || []).length ? h('h6', { text: 'New evidence it found' }) : null,
    list(d.evidence, e => h('li', {}, h('button', { class: 'cite ev', type: 'button', text: e.ref, onclick: () => openItem(e) }), ` ${e.holder || e.title}, ${e.city || ''}${e.state ? ', ' + e.state : ''} · ${e.dateText || ''}`)),
    strs(j.nextSearches).length ? h('h6', { text: 'Search next' }) : null,
    h('div', { class: 'tags' }, strs(j.nextSearches).map(q => h('button', { class: 'tag', type: 'button', text: q, onclick: () => { closePanel(); aiSearchPapers(q, null, null); } }))),
    h('p', { class: 'warn', text: 'Written by AI. Every number opens the clipping it rests on; C is your case file, E is new evidence. Check before you believe it.' }));
  const more = h('button', { class: 'btn sm', type: 'button', text: folded ? 'Read the dossier' : 'Fold it', onclick: () => { detail.hidden = !detail.hidden; more.textContent = detail.hidden ? 'Read the dossier' : 'Fold it'; } });
  box.body.replaceChildren(
    h('h5', { text: j.headline || 'Findings' }),
    j.summary ? citeLine('p', j.summary, [], open) : null,
    detail, h('div', { class: 'row' }, more));
  return box.el;
}

/* ---------- a newspaper topic of your own, in era words ---------- */
function customTopicField(tg) {
  const inp = h('input', { type: 'text', placeholder: 'Your own topic: ufo, bigfoot, flu…', enterkeyhint: 'done', 'aria-label': 'Your own newspaper topic' });
  const note = h('div', { class: 'meta' });
  const go = async () => {
    const q = inp.value.trim(); if (!q) return;
    note.textContent = 'Finding the words of the time…';
    const r = await eraTranslate(q, S.from, S.to);
    const phrases = (r.phrases.length ? r.phrases : [q.toLowerCase()]).slice(0, 3);
    TOPICS.custom = { name: cut(q, 18), q: phrases };
    store.set('ai.topic', TOPICS.custom);
    S.topic = 'custom'; store.set('topic', 'custom'); S.trace = null;
    if (!S.on.papers) { toggleLayer('papers', true); tg.setAttribute('aria-pressed', 'true'); } else { LIVE.papers.last = null; scheduleLive(); }
    openLayersSheet();
    toast(r.how ? `Searching the papers for ${phrases.map(p => '“' + p + '”').join(', ')}` : 'Searching the papers for exactly that', 4000);
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  return h('div', { style: 'margin-top:10px' }, h('div', { class: 'field', style: 'margin:0' }, inp, h('button', { class: 'btn ai', type: 'button', onclick: go }, ico('quill'), 'Use')), note);
}
