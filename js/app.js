/**
 * app.js — controller and views.
 *
 * Every piece of user text reaches the page through textContent, never
 * innerHTML. The only innerHTML in this file is static icon markup and
 * SVG built from numbers.
 *
 * Nothing readable leaves this browser. Entries, settings and tab names
 * are sealed with vault.js before any request; the worker only routes.
 */
(() => {
  const $ = id => document.getElementById(id);
  // https only, except a local worker during development.
  const okUrl = u => /^https:\/\/[^\s]+$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(u);

  // ── tiny DOM builder ─────────────────────────────────────────────────
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;            // static markup only
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICON = {
    mark: '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="12" fill="none" style="stroke:var(--cold)" stroke-width="3.5"/><path d="M16 16 L22 8" style="stroke:var(--warm)" stroke-width="3" stroke-linecap="round"/><circle cx="16" cy="16" r="2.5" style="fill:var(--ink)"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    eye:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    drop: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/></svg>',
  };
  const icon = (name, cls) => h('span', { class: cls, html: ICON[name], style: 'display:inline-flex' });

  // ── state ────────────────────────────────────────────────────────────
  const S = {
    me: null,           // { id, displayName, wrappedDataKey, hasGoogle }
    dataKey: null,      // this person's data key (CryptoKey)
    forecasts: [],      // decorated: key, label, relation, cycleLength, ...
    active: null,
    raw: {},            // fid → Map(id → entry as the server sent it)
    cursor: {},
    gConfig: null,
  };
  const activeForecast = () => S.forecasts.find(f => f.id === S.active);

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3400);
  }
  function uid(n = 12) {
    const b = crypto.getRandomValues(new Uint8Array(n));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function busy(btn, fn) {
    btn.disabled = true;
    try { return await fn(); }
    catch (e) { console.error(e); toast(e.message || 'Something went wrong'); }
    finally { btn.disabled = false; }
  }
  const check = (label) => {
    const box = h('input', { type: 'checkbox' });
    const row = h('label', { class: 'row small check' }, box, h('span', { text: label }));
    row.checked = () => box.checked;
    return row;
  };
  const cleanUrl = () => history.replaceState(null, '', location.pathname);

  // ── decrypting what the worker sends ─────────────────────────────────
  const DEFAULT_SHARED = { cycleLength: 28, periodLength: 5, asksDesire: false, context: {} };
  // The whole shared settings blob, so saving one field never drops another.
  const sharedOf = (f, patch = {}) => ({
    cycleLength: f.cycleLength, periodLength: f.periodLength, asksDesire: f.asksDesire, context: f.context || {}, ...patch,
  });

  async function decorate(f) {
    const k = S.dataKey && f.wrappedKey ? await Vault.unwrapForecast(S.dataKey, f.wrappedKey, f.id, f.kcv) : null;
    let shared = { ...DEFAULT_SHARED };
    if (k && f.sharedEnc) { try { shared = { ...shared, ...await Vault.open(k.key, f.sharedEnc, `shared:${f.id}`) }; } catch {} }
    let own = { label: 'Forecast', relation: 'partner', callFirst: true, solo: false };
    if (f.role === 'owner' && f.ownerEnc) { try { own = { ...own, ...await Vault.open(S.dataKey, f.ownerEnc, `owner:${f.id}`) }; } catch {} }
    Object.assign(f, { key: k, locked: !k, ...shared, ...(f.role === 'owner' ? own : {}) });
    f.typical = Insights.projectionTable(f.context);   // null = the textbook table
    f.isSolo = f.role === 'owner' && !!f.solo && !f.subjectId;
    return f;
  }

  async function decryptEntry(f, e) {
    if (e.deleted) return e;
    const key = e.keyRef === 'a' ? S.dataKey : f.key?.key;
    try {
      const p = await Vault.open(key, e.ct, `${f.id}:${e.id}`);
      return { ...e, kind: p.kind, date: p.date, body: p.body ?? null, fields: p.fields || {} };
    } catch { return { ...e, unreadable: true }; }
  }

  // Decrypted view of a forecast. Cached per server entry, since entries
  // never change once written.
  const plainCache = new Map();
  async function plainEntries(f) {
    const all = [...(S.raw[f.id]?.values() || [])];
    const todo = all.filter(e => !plainCache.has(e.id));
    const done = await Promise.all(todo.map(e => decryptEntry(f, e)));
    todo.forEach((e, i) => plainCache.set(e.id, done[i]));
    const out = all.map(e => plainCache.get(e.id));
    const resolved = resolveEntries(out);
    return { entries: resolved.filter(e => !e.unreadable), unreadable: resolved.filter(e => e.unreadable).length };
  }

  const authorName = (f, e) => e.authorId === S.me.id ? 'You'
    : e.authorRole === 'owner' ? f.ownerName : (f.subjectName || 'Her');

  async function writeEntry(f, payload, visibility) {
    const id = uid();
    const privateEntry = visibility === 'private';
    const key = privateEntry ? S.dataKey : f.key.key;
    const ct = await Vault.seal(key, payload, `${f.id}:${id}`);
    await save(f.id, [{ id, visibility, keyRef: privateEntry ? 'a' : 'f', ct }]);
  }
  const deleteEntry = (f, e) => save(f.id, [{ id: uid(), visibility: e.visibility, supersedes: e.id, deleted: true }]);

  // ── boot ─────────────────────────────────────────────────────────────
  async function boot() {
    const q = new URLSearchParams(location.search);
    const frag = new URLSearchParams(location.hash.slice(1));
    const pending = {
      invite: q.get('invite'), unlock: q.get('unlock'), k: frag.get('k'),
    };

    let base = Local.get('worker');
    const fromLink = q.get('w');
    if (!base && fromLink && okUrl(fromLink)) { base = fromLink; Local.set('worker', base); }
    if (base) Api.setBase(base);
    Api.setSession(Local.get('session'));

    if (!base) return gateWorker(() => route(pending));
    route(pending);
  }

  async function route(pending) {
    if (pending.invite) return gateJoin(pending.invite, pending.k);
    if (!Local.get('session')) return gateSignIn();
    // Seen this account on this device before? Show it straight away from
    // the device cache and check with the server in the background.
    const sid = Local.get('session');
    const cached = await Vault.cacheGet('me');
    if (cached?.sid === sid && cached.me?.person) {
      S.me = cached.me.person;
      S.dataKey = await Vault.loadDataKey(S.me.id);
      if (S.dataKey) {
        S.meSnapshot = JSON.stringify(cached.me);
        await enterApp(cached.me.forecasts, pending);
        refreshMe();
        return;
      }
    }
    showGate(h('div', { class: 'gate-card sheet' }, ...gateHeader('Forecast', 'Loading your forecasts\u2026')));
    try {
      const me = await Api.me();
      Vault.cachePut('me', { sid, me });
      S.meSnapshot = JSON.stringify(me);
      S.me = me.person;
      S.dataKey = await Vault.loadDataKey(S.me.id);
      if (!S.dataKey) return gateUnlock(() => enterApp(me.forecasts, pending));
      await enterApp(me.forecasts, pending);
    } catch (e) {
      if (e.status === 401) { Local.set('session', ''); return gateSignIn(); }
      showGate(h('div', { class: 'gate-card sheet' },
        ...gateHeader('Can\u2019t reach Forecast', e.message),
        h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again')));
    }
  }

  function showGate(card) {
    $('app').hidden = true;
    const g = $('gate');
    g.replaceChildren(card);
    g.hidden = false;
    window.scrollTo(0, 0);
  }
  function gateHeader(title, sub) {
    return [h('span', { class: 'gate-mark', html: ICON.mark }), h('h1', { text: title }), sub ? h('p', { class: 'muted', text: sub }) : null];
  }
  const backLink = () => h('button', { class: 'linky', type: 'button', onclick: gateSignIn }, 'Back');

  // ── gate: worker address ─────────────────────────────────────────────
  function gateWorker(next) {
    const input = h('input', { type: 'url', placeholder: 'https://your-worker.workers.dev', autocomplete: 'off', spellcheck: 'false', inputmode: 'url' });
    const go = h('button', { class: 'btn', type: 'button' }, 'Connect');
    go.onclick = () => busy(go, async () => {
      const url = input.value.trim().replace(/\/+$/, '');
      if (!okUrl(url)) return toast('Enter the full https:// address.');
      if (!(await Api.ping(url))) return toast('That address did not answer as a Forecast worker.');
      Local.set('worker', url);
      Api.setBase(url);
      next();
    });
    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader('Forecast', 'A shared cycle forecast for the people you choose.'),
      h('label', { class: 'field-group' }, h('span', { class: 'field-name', text: 'Sync address' }), input),
      go,
      h('p', { class: 'small muted', text: 'This is the worker address whoever set up Forecast gave you. It is stored on this device only.' })));
  }

  // ── gate: sign in ────────────────────────────────────────────────────
  function gateSignIn() {
    const gbox = h('div');
    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader('Forecast', 'A shared cycle forecast for the people you choose.'),
      gbox,
      h('button', { class: 'btn', type: 'button', onclick: () => gateSignup() }, 'Create an account'),
      h('button', { class: 'btn quiet', type: 'button', onclick: gateRecover }, 'Sign in with a recovery key'),
      h('button', { class: 'btn quiet', type: 'button', onclick: gatePasteInvite }, 'I have an invite link'),
      h('button', { class: 'linky', type: 'button', onclick: () => { Local.set('worker', ''); location.reload(); } }, 'Use a different sync address')));
    renderGoogle(gbox, 'signin');
  }

  function nicknameField() {
    return h('input', { type: 'text', placeholder: 'A nickname, not your full name', autocomplete: 'nickname', maxlength: 24 });
  }

  // ── gate: create account ─────────────────────────────────────────────
  // `google` is an ID token from a Google sign-in that matched no account.
  async function gateSignup(google = null) {
    const nick = nicknameField();
    const adult = check('I\u2019m 18 or older');
    const ts = h('div');
    const go = h('button', { class: 'btn', type: 'button' }, 'Create account');
    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader('Create an account', google
        ? 'That Google account isn\u2019t set up yet. Pick a nickname and it will be linked to your new account.'
        : 'Just a nickname. No email, no full name.'),
      h('label', { class: 'field-group' }, h('span', { class: 'field-name', text: 'Nickname' }), nick),
      adult, ts, go,
      h('p', { class: 'small muted', text: 'Invited by someone? Use their invite link instead.' }),
      backLink()));
    const token = await renderTurnstile(ts);

    go.onclick = () => busy(go, async () => {
      if (!nick.value.trim()) return toast('Choose a nickname.');
      if (!adult.checked()) return toast('Forecast is for adults 18 and over.');
      const id = await Vault.newIdentity();
      const r = await Api.signup({
        displayName: nick.value.trim(), loginSecret: id.loginSecret, wrappedDataKey: id.wrappedDataKey,
        adult: true, turnstileToken: token(), idToken: google || undefined,
      });
      await Vault.saveDataKey(r.person.id, id.dataKey);
      Local.set('session', r.sessionId);
      Api.setSession(r.sessionId);
      gateShowRecovery(id.recoveryText, () => route({}));
    });
  }

  // ── gate: show a recovery key once ───────────────────────────────────
  function gateShowRecovery(text, next, intro) {
    const saved = check('I\u2019ve saved my recovery key somewhere safe');
    const go = h('button', { class: 'btn', type: 'button' }, 'Continue');
    go.onclick = () => { if (!saved.checked()) return toast('Save your recovery key first.'); next(); };
    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader('Your recovery key', intro || 'This is the only way back into your account on a new device. Nobody else has a copy, including whoever runs this site, so it can\u2019t be reset for you.'),
      h('p', { class: 'recovery', text: text }),
      h('div', { class: 'row' },
        h('button', { class: 'btn quiet', type: 'button', onclick: async () => {
          try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the key and copy it'); }
        } }, 'Copy'),
        h('button', { class: 'btn quiet', type: 'button', onclick: () => download('forecast-recovery-key.txt',
          `Forecast recovery key\n\n${text}\n\nKeep this private. Anyone with it can open your account.\n`, 'text/plain') }, 'Download')),
      h('p', { class: 'small muted', text: 'A password manager is a good place for it.' }),
      saved, go));
  }

  function download(name, text, type = 'application/json') {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ── gate: sign in with a recovery key ────────────────────────────────
  function gateRecover() {
    const input = h('textarea', { placeholder: 'XXXX-XXXX-XXXX-…', spellcheck: 'false', autocomplete: 'off', rows: 3, class: 'mono' });
    const go = h('button', { class: 'btn', type: 'button' }, 'Sign in');
    go.onclick = () => busy(go, async () => {
      const d = await Vault.fromRecoveryText(input.value);
      if (!d) return toast('That isn\u2019t a complete recovery key.');
      const r = await Api.recover(d.loginSecret);
      const key = await d.unwrap(r.person.wrappedDataKey);
      if (!key) return toast('That key didn\u2019t unlock the account.');
      await Vault.saveDataKey(r.person.id, key);
      Local.set('session', r.sessionId);
      Api.setSession(r.sessionId);
      route({});
    });
    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader('Sign in with your recovery key'),
      input, go, backLink()));
  }

  // ── gate: signed in, but this device has no data key ─────────────────
  function gateUnlock(next) {
    const input = h('textarea', { placeholder: 'XXXX-XXXX-XXXX-…', spellcheck: 'false', autocomplete: 'off', rows: 3, class: 'mono' });
    const go = h('button', { class: 'btn', type: 'button' }, 'Unlock');
    go.onclick = () => busy(go, async () => {
      const d = await Vault.fromRecoveryText(input.value);
      const key = d && await d.unwrap(S.me.wrappedDataKey);
      if (!key) return toast('That recovery key doesn\u2019t match this account.');
      await Vault.saveDataKey(S.me.id, key);
      S.dataKey = key;
      next();
    });
    const lost = h('button', { class: 'linky', type: 'button' }, 'I lost my recovery key');
    lost.onclick = () => busy(lost, async () => {
      if (!confirm('This makes a new recovery key and a new data key. Your private notes become permanently unreadable, and each shared forecast stays locked until the other person sends you an unlock link. Continue?')) return;
      const id = await Vault.newIdentity();
      const r = await Api.rekey({ loginSecret: id.loginSecret, wrappedDataKey: id.wrappedDataKey });
      S.me = r.person;
      await Vault.saveDataKey(S.me.id, id.dataKey);
      S.dataKey = id.dataKey;
      gateShowRecovery(id.recoveryText, next, 'Your new recovery key. The old one no longer works.');
    });
    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader(`Welcome back, ${S.me.displayName}`, 'Enter your recovery key to unlock your forecasts on this device.'),
      input, go, lost,
      h('button', { class: 'linky', type: 'button', onclick: signOut }, 'Sign out')));
  }

  function gatePasteInvite() {
    const input = h('input', { type: 'text', placeholder: 'Paste the whole link', spellcheck: 'false' });
    const go = h('button', { class: 'btn', type: 'button' }, 'Continue');
    go.onclick = () => {
      let u;
      try { u = new URL(input.value.trim()); } catch { return toast('Paste the complete link, starting with https.'); }
      const token = u.searchParams.get('invite');
      if (!token) return toast('That doesn\u2019t look like an invite link.');
      const w = u.searchParams.get('w');
      if (w && !Api.getBase() && okUrl(w)) { Local.set('worker', w); Api.setBase(w); }
      gateJoin(token, new URLSearchParams(u.hash.slice(1)).get('k'));
    };
    showGate(h('div', { class: 'gate-card sheet' }, ...gateHeader('Join with an invite'), input, go, backLink()));
  }

  // ── gate: join from an invite ────────────────────────────────────────
  async function gateJoin(token, kText) {
    const fail = (title, msg) => showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader(title, msg),
      h('button', { class: 'btn quiet', type: 'button', onclick: () => { cleanUrl(); gateSignIn(); } }, 'Go to sign in')));

    let preview;
    try { preview = await Api.invitePreview(token); }
    catch (e) { return fail('This invite can\u2019t be used', `${e.message}. Ask whoever sent it for a new link.`); }

    const raw = Vault.parseFragmentKey(kText);
    const fk = raw && await Vault.forecastFromRaw(raw, preview.forecastId, preview.kcv);
    if (!fk) return fail('This link is incomplete', 'Part of the link is missing or changed, often because a messaging app cut it off. Ask for it to be sent again, ideally by copy and paste.');

    // Already signed in here? Attach to that account, after unlocking it.
    let me = null;
    if (Local.get('session')) { try { me = await Api.me(); } catch {} }
    if (me) {
      S.me = me.person;
      S.dataKey = await Vault.loadDataKey(S.me.id);
      if (!S.dataKey) return gateUnlock(() => gateJoin(token, kText));
    }

    const owner = preview.ownerName;
    const nick = nicknameField();
    const adult = check('I\u2019m 18 or older');
    const go = h('button', { class: 'btn', type: 'button' }, 'Accept invite');
    const start = h('input', { type: 'date', max: Dates.today() });

    go.onclick = () => busy(go, async () => {
      if (!me && !nick.value.trim()) return toast('Choose a nickname.');
      if (!adult.checked()) return toast('Forecast is for adults 18 and over.');
      let r, id = null;
      if (me) {
        r = await Api.redeem({ inviteToken: token, adult: true,
          wrappedKey: await Vault.wrapForecast(S.dataKey, raw, preview.forecastId) });
      } else {
        id = await Vault.newIdentity();
        r = await Api.redeem({ inviteToken: token, adult: true,
          wrappedKey: await Vault.wrapForecast(id.dataKey, raw, preview.forecastId),
          signup: { displayName: nick.value.trim(), loginSecret: id.loginSecret, wrappedDataKey: id.wrappedDataKey } });
        await Vault.saveDataKey(r.person.id, id.dataKey);
        S.dataKey = id.dataKey;
      }
      S.me = r.person;
      Local.set('session', r.sessionId);
      Api.setSession(r.sessionId);
      Local.set('tab', r.forecastId);
      cleanUrl();
      if (start.value) {
        const f = { id: r.forecastId, key: fk };
        const eid = uid();
        await Api.write(f.id, [{ id: eid, visibility: 'shared', keyRef: 'f',
          ct: await Vault.seal(fk.key, { kind: 'period', date: start.value }, `${f.id}:${eid}`) }]);
      }
      if (id) gateShowRecovery(id.recoveryText, () => route({}));
      else route({});
    });

    showGate(h('div', { class: 'gate-card sheet' },
      ...gateHeader(`${owner} invited you`, 'Forecast estimates where you are in your cycle and lets you log how you\u2019re feeling, if you want to.'),
      h('div', { class: 'notice' },
        h('strong', { text: 'What gets shared' }),
        h('ul', {},
          h('li', { text: `${owner} sees your period start dates and anything you mark Shared.` }),
          h('li', { text: 'Anything you mark Only me is encrypted so only you can read it.' }),
          h('li', { text: `${owner} can also keep private notes you won\u2019t see.` }),
          h('li', { text: `You can stop sharing at any time, and erase what you shared. ${owner} isn\u2019t notified.` }),
          h('li', { text: 'Everything is end-to-end encrypted. Whoever runs this site can\u2019t read it.' }))),
      me ? h('p', { text: `You\u2019ll join as ${S.me.displayName}.` })
         : h('label', { class: 'field-group' }, h('span', { class: 'field-name', text: 'Nickname' }), nick),
      h('label', { class: 'field-group' }, h('span', { class: 'field-name', text: 'First day of your last period (optional)' }), start),
      adult, go,
      h('p', { class: 'small muted', text: 'Cycle predictions are estimates. They are not medical advice or birth control.' })));
  }

  // ── Google and Turnstile ─────────────────────────────────────────────
  async function config() {
    try { return S.gConfig ||= await Api.config(); } catch { return {}; }
  }
  function loadScript(src) {
    return new Promise(res => {
      if ([...document.scripts].some(s => s.src === src)) return res();
      const s = h('script', { src, async: true });
      s.onload = res; s.onerror = res;
      document.head.append(s);
    });
  }

  async function renderGoogle(host, mode) {
    const cfg = await config();
    if (!cfg.googleEnabled) return;
    await loadScript('https://accounts.google.com/gsi/client');
    if (!window.google?.accounts?.id) return;
    google.accounts.id.initialize({
      client_id: cfg.googleClientId,
      callback: async ({ credential }) => {
        try {
          if (mode === 'link') {
            const r = await Api.googleLink(credential);
            S.me = r.person;
            toast('Google linked. You can use it to sign in on another device.');
            closePanel();
            return;
          }
          try {
            const r = await Api.google(credential);
            Local.set('session', r.sessionId);
            Api.setSession(r.sessionId);
            route({});
          } catch (e) {
            if (e.status === 404) return gateSignup(credential);
            throw e;
          }
        } catch (e) { toast(e.message); }
      },
    });
    // Google's button is an iframe capped at 400px wide, so it can't stretch
    // like the other buttons. Fill the row where it fits (phones) and
    // center it where it doesn't.
    host.classList.add('gbtn');
    await new Promise(requestAnimationFrame);
    const width = Math.round(Math.min(400, Math.max(200, host.clientWidth || 300)));
    google.accounts.id.renderButton(host, { theme: 'outline', size: 'large', width, text: mode === 'link' ? 'signin_with' : 'continue_with' });
  }

  // Returns a function that yields the current token ('' when Turnstile is
  // not configured on the worker).
  async function renderTurnstile(host) {
    let token = '';
    const cfg = await config();
    if (!cfg.turnstileSiteKey) return () => token;
    await loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
    if (window.turnstile) {
      window.turnstile.render(host, {
        sitekey: cfg.turnstileSiteKey,
        callback: t => { token = t; },
        'expired-callback': () => { token = ''; },
      });
    }
    return () => token;
  }

  // ── app ──────────────────────────────────────────────────────────────
  async function enterApp(forecasts, pending = {}) {
    S.forecasts = [];
    for (const f of forecasts) S.forecasts.push(await decorate(f));

    if (pending.unlock) await applyUnlockLink(pending.unlock, pending.k);

    const saved = S.active || Local.get('tab');
    S.active = S.forecasts.some(f => f.id === saved) ? saved : S.forecasts[0]?.id || null;

    $('gate').hidden = true;
    $('app').hidden = false;
    $('brand').replaceChildren(h('span', { html: ICON.mark, style: 'display:inline-flex' }), 'Forecast');
    $('settingsBtn').innerHTML = ICON.gear;
    $('settingsBtn').onclick = openSettings;
    renderTabs();
    lastWidth = $('main').clientWidth;
    if (S.active) await loadCached(S.active);
    await render();
    if (S.active) syncInBackground(S.active);
  }

  // Check the account with the server after showing the cached copy.
  // Updates tabs and settings if anything changed elsewhere.
  async function refreshMe() {
    let me;
    try { me = await Api.me(); }
    catch (e) {
      if (e.status === 401) { Local.set('session', ''); Vault.cacheDelete('me'); return gateSignIn(); }
      return;    // offline or the server is slow: the cached view stays
    }
    Vault.cachePut('me', { sid: Local.get('session'), me });
    const snap = JSON.stringify(me);
    if (snap === S.meSnapshot) return;
    S.meSnapshot = snap;
    S.me = me.person;
    const list = [];
    for (const f of me.forecasts) {
      const old = S.forecasts.find(x => x.id === f.id);
      // Someone left or was removed: she may have erased what she wrote, so
      // this tab gets a full sync rather than an incremental one.
      if (old && old.subjectId && old.subjectId !== f.subjectId) { fullAt[f.id] = 0; delete S.raw[f.id]; Vault.cacheDelete(cacheKey(f.id)); }
      list.push(await decorate(f));
    }
    // Forget the cache of any tab this account no longer has.
    for (const old of S.forecasts) if (!list.some(f => f.id === old.id)) { Vault.cacheDelete(cacheKey(old.id)); delete S.raw[old.id]; }
    S.forecasts = list;
    if (!list.some(f => f.id === S.active)) { S.active = list[0]?.id || null; Local.set('tab', S.active || ''); resetDecks(); }
    renderTabs();
    if (S.active) { await loadCached(S.active); syncInBackground(S.active); }
    if (typingNow()) S.stale = true; else await render();
  }

  // An unlock link carries a forecast key for a member whose device lost
  // it. It only works for someone who is already a member.
  async function applyUnlockLink(fid, kText) {
    cleanUrl();
    const f = S.forecasts.find(x => x.id === fid);
    const raw = Vault.parseFragmentKey(kText);
    if (!f) return toast('That unlock link is for a forecast you aren\u2019t part of.');
    const fk = raw && await Vault.forecastFromRaw(raw, f.id, f.kcv);
    if (!fk) return toast('That unlock link is incomplete or doesn\u2019t match.');
    await Api.putKey(f.id, await Vault.wrapForecast(S.dataKey, raw, f.id));
    f.wrappedKey = await Vault.wrapForecast(S.dataKey, raw, f.id);
    await decorate(f);
    S.active = f.id; Local.set('tab', f.id);
    toast('Forecast unlocked on this device');
  }

  const tabName = f => f.role === 'owner' ? f.label : `Shared with ${f.ownerName}`;

  function renderTabs() {
    const tabs = S.forecasts.map(f => h('button', {
      class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(f.id === S.active),
      onclick: async () => {
        S.active = f.id; Local.set('tab', f.id); resetDecks();
        renderTabs();
        await loadCached(f.id);
        await render();
        syncInBackground(f.id);
      },
    }, tabName(f),
       f.locked ? h('span', { class: 'tag', text: 'locked' })
       : f.isSolo ? h('span', { class: 'tag', text: 'solo' })
       : f.role === 'owner' && !f.subjectId ? h('span', { class: 'tag', text: 'invite' }) : null));
    tabs.push(h('button', { class: 'tab', type: 'button', 'aria-label': 'Add a forecast', onclick: openNewForecast }, '+ Add'));
    $('tabs').replaceChildren(...tabs);
  }

  // ── sync, with a device cache ────────────────────────────────────────
  // Entries are kept on the device exactly as the server sent them, still
  // encrypted. A visit shows them at once and pulls only what's new. Every
  // few hours a full sync runs instead, which also picks up deletions.
  //
  // A sync builds into a new map and swaps it in at the end, so a render
  // that happens mid-sync never sees a half-empty forecast.
  const FULL_EVERY = 6 * 60 * 60 * 1000;
  const inFlight = {}, fullAt = {}, syncError = {};
  let syncing = 0;
  const cacheKey = fid => `${S.me.id}:f:${fid}`;

  function setSyncing(d) {
    syncing = Math.max(0, syncing + d);
    const el = $('syncState');
    if (el) el.hidden = syncing === 0;
  }

  async function loadCached(fid) {
    if (S.raw[fid]) return true;
    const c = await Vault.cacheGet(cacheKey(fid));
    if (!c?.entries) return false;
    S.raw[fid] = new Map(c.entries.map(e => [e.id, e]));
    S.cursor[fid] = c.cursor || '';
    fullAt[fid] = c.fullAt || 0;
    return true;
  }

  function persist(fid) {
    if (!S.raw[fid] || !S.me) return;
    Vault.cachePut(cacheKey(fid), { entries: [...S.raw[fid].values()], cursor: S.cursor[fid] || '', fullAt: fullAt[fid] || 0 });
  }

  /** Sync one forecast. Resolves true if anything changed. */
  function refresh(fid, full = false) {
    if (inFlight[fid]) return inFlight[fid];
    const run = (async () => {
      await null;
      const f = S.forecasts.find(x => x.id === fid);
      if (!f || f.locked) return false;
      setSyncing(1);
      try {
        await loadCached(fid);
        const whole = full || !S.raw[fid] || Date.now() - (fullAt[fid] || 0) > FULL_EVERY;
        const next = whole ? new Map() : new Map(S.raw[fid]);
        let cursor = whole ? '' : (S.cursor[fid] || '');
        // Re-pull the last five minutes to absorb KV list lag; entries never
        // change, so the overlap is harmless.
        let since = cursor ? String(Math.max(0, +cursor - 300000)).padStart(13, '0') : '';
        for (let page = 0; page < 50; page++) {
          const r = await Api.sync(fid, since);
          for (const e of r.entries) next.set(e.id, e);
          if (r.cursor) cursor = r.cursor;
          if (!r.more) break;
          since = r.cursor;
        }
        const prev = S.raw[fid];
        const changed = !prev || prev.size !== next.size || [...next.keys()].some(k => !prev.has(k));
        S.raw[fid] = next;
        S.cursor[fid] = cursor;
        if (whole) fullAt[fid] = Date.now();
        delete syncError[fid];
        persist(fid);
        return changed;
      } finally { setSyncing(-1); }
    })();
    inFlight[fid] = run;
    run.finally(() => { if (inFlight[fid] === run) delete inFlight[fid]; }).catch(() => {});
    return run;
  }

  function syncInBackground(fid) {
    refresh(fid).then(changed => {
      if (!changed || fid !== S.active || $('app').hidden) return;
      if (typingNow()) S.stale = true; else render();
    }).catch(e => {
      if (e.status === 401) { Local.set('session', ''); Vault.cacheDelete('me'); return gateSignIn(); }
      // Only worth showing when there is nothing on screen to fall back on.
      if (!S.raw[fid] && fid === S.active) { syncError[fid] = e.message; render(); }
    });
  }

  function typingNow() {
    return [...document.querySelectorAll('#main textarea')].some(t => t.value.trim())
      || !!document.querySelector('#main .composer-body[data-dirty]')
      || /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '');
  }

  async function save(fid, entries) {
    const r = await Api.write(fid, entries);
    for (const e of r.written) S.raw[fid].set(e.id, e);
    persist(fid);
    await render();
  }

  // ── render ───────────────────────────────────────────────────────────
  let renderSeq = 0;
  async function render() {
    const seq = ++renderSeq;
    const f = activeForecast();
    let kids;
    if (!f) kids = [emptyState()];
    else if (f.locked) kids = [lockedView(f)];
    else if (!S.raw[f.id]) kids = [syncView(f)];
    else {
      const { entries, unreadable } = await plainEntries(f);
      kids = f.role === 'owner' ? ownerView(f, entries) : subjectView(f, entries);
      if (unreadable) kids.push(h('p', { class: 'small muted', style: 'text-align:center',
        text: `${unreadable} older ${unreadable === 1 ? 'entry was' : 'entries were'} sealed with a key this device no longer has.` }));
    }
    if (seq === renderSeq) $('main').replaceChildren(...kids);
  }

  // First visit to a tab on this device: nothing cached yet.
  function syncView(f) {
    if (syncError[f.id]) {
      return h('section', { class: 'sheet' },
        h('h2', { text: 'Couldn\u2019t load this forecast' }),
        h('p', { class: 'muted', text: syncError[f.id] }),
        h('button', { class: 'btn', type: 'button', onclick: () => { delete syncError[f.id]; render(); syncInBackground(f.id); } }, 'Try again'));
    }
    return h('section', { class: 'sheet syncing' },
      h('p', { class: 'muted', text: 'Syncing this forecast\u2026' }),
      h('p', { class: 'small muted', text: 'The first time on a device takes a moment. After that it opens straight away.' }));
  }

  function emptyState() {
    return h('section', { class: 'sheet' },
      h('h2', { text: 'Start your first forecast' }),
      h('p', { class: 'muted', text: 'Each forecast is one person. Create one and send her the invite link. When she accepts, she can set day one of her cycle and log how she\u2019s feeling.' }),
      h('button', { class: 'btn', type: 'button', onclick: openNewForecast }, 'Create a forecast'));
  }

  function lockedView(f) {
    const other = f.role === 'owner' ? f.subjectName : f.ownerName;
    return h('section', { class: 'sheet' },
      h('h2', { text: 'Locked on this device' }),
      h('p', { class: 'muted', text: other
        ? `This forecast was sealed with a key this account no longer has. Ask ${other} to send you an unlock link from Settings.`
        : 'This forecast was sealed with a key this account no longer has, and nobody else holds it. You can delete it from Settings and start a new one.' }));
  }

  function cycleOf(f, entries) {
    return Cycle.compute(entries.filter(e => e.kind === 'period').map(e => e.date), f);
  }

  // ── owner ────────────────────────────────────────────────────────────
  // "Make your call first": while her report for today is in and he hasn't
  // logged his own read, her today readings are held back from every part
  // of his view, so his read is a real, blind call.
  function sealState(f, entries, today) {
    if (!f.subjectId || f.callFirst === false) return false;
    const hers = entries.some(e => e.kind === 'reading' && e.authorRole === 'subject' && e.date === today);
    const his = entries.some(e => e.kind === 'reading' && e.authorRole === 'owner' && e.date === today);
    return hers && !his;
  }

  function ownerView(f, allEntries) {
    const today = Dates.today();
    const sealed = sealState(f, allEntries, today);
    const entries = sealed
      ? allEntries.filter(e => !(e.kind === 'reading' && e.authorRole === 'subject' && e.date === today))
      : allEntries;
    const cycle = cycleOf(f, entries);
    const readings = readingsFor(entries, today, f.subjectId);
    const herName = f.subjectName || f.label;
    const partner = f.relation === 'partner';
    const out = [];

    if (f.isSolo) out.push(soloNote(f));
    else if (!f.subjectId) out.push(inviteCard(f));
    out.push(hero(cycle, herName, f, entries));
    const starts = entries.filter(e => e.kind === 'period').map(e => e.date);
    const todayBody = todayCard(estimateReadings(entries, starts, f, f.subjectId, today), partner, f.subjectId ? 'her' : null, herName,
      trendReadings(entries, starts, f, f.subjectId, today), Insights.todayNote(f.context, false));
    // Solo: Model Guidance compares her reports with yours, and there are
    // no reports from her, so the top deck is just Today.
    out.push(deck('now', [
      { title: 'Today', aside: Dates.pretty(today), body: sealed ? [sealedBanner(herName), todayBody] : todayBody },
      ...(f.isSolo ? [] : [modelPanel(f, entries, { you: false, sealed, herName, partner })]),
    ], { rotate: !f.isSolo }));

    const adv = Advisory.forOwner({ cycle, readings, relation: f.relation, name: herName, date: today });
    out.push(h('section', { class: 'advisory' + (/Clear|Fair/.test(adv.headline) ? ' fair' : '') },
      h('h2', { text: adv.headline }),
      h('ul', {}, [...adv.lines, Insights.advisoryLine(f.context || {}, partner)].filter(Boolean).map(l => h('li', { text: l }))),
      h('p', { class: 'motto', text: partner
        ? 'Helping partners navigate the changing climate of a relationship, one hormonal front at a time.'
        : 'Helping you be the one who remembers.' })));

    out.push(deck('ref', [hormonePanel(cycle, f, false), patternPanel(cycle, f, entries, partner, false, herName)]));

    const other = f.subjectId ? f.subjectName : null;
    const myToday = myLatestToday(allEntries, 'owner');
    out.push(composer(sealed ? 'Make your call' : Object.keys(myToday).length ? 'Update your read'
      : f.isSolo ? 'Log your observations' : `Log ${herName}\u2019s readings`, readingForm({
      showDesire: partner, peri: !!f.context?.perimenopause, otherName: other, defaultVis: 'shared', prefill: myToday,
      onSave: async (fields, body, vis, date) => {
        // A call is blind if her report for that date wasn't visible yet.
        const herVisible = allEntries.some(e => e.kind === 'reading' && e.authorRole === 'subject' && e.date === date);
        const called = (date === today && sealed) || !herVisible;
        await writeEntry(f, { kind: 'reading', date, fields: { ...fields, ...(called ? { called: true } : {}) }, body }, vis);
        if (sealed && date === today) return reveal(f, herName);
      },
    }), sealed));
    out.push(composer('Add a note', noteForm({ otherName: other, defaultVis: 'private',
      onSave: (body, vis, date) => writeEntry(f, { kind: 'note', date, body }, vis) })));
    out.push(composer('Log a period start', periodForm(d => writeEntry(f, { kind: 'period', date: d }, 'shared'))));
    out.push(timeline(f, entries));
    return out;
  }

  /** This person's latest value per measure today, from their own readings. */
  function myLatestToday(entries, role) {
    const out = {};
    entries.filter(e => e.kind === 'reading' && e.authorRole === role && e.authorId === S.me.id && e.date === Dates.today())
      .sort((a, b) => a.createdAt - b.createdAt)
      .forEach(e => { for (const k of ['mood', 'energy', 'desire', 'social']) if (e.fields?.[k]) out[k] = e.fields[k]; });
    return out;
  }

  function sealedBanner(herName) {
    return h('div', { class: 'sealed' },
      h('strong', { text: `${herName}\u2019s report for today is in.` }),
      h('p', { class: 'small', text: 'Make your call first: log your read of her day, then both are revealed side by side.' }),
      h('button', { class: 'btn', type: 'button', onclick: () => {
        const d = [...document.querySelectorAll('details.composer')].find(x => x.querySelector('summary')?.textContent === 'Make your call');
        if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      } }, 'Make my call'));
  }

  // After a blind call, jump to Model Guidance and say how it went.
  async function reveal(f, herName) {
    const { entries } = await plainEntries(f);
    const s = Models.summary(entries, { today: Dates.today(), scoreDesire: Models.desireOptIn(entries) });
    holdDeck('now', 1);   // Model Guidance, held so the result doesn't rotate away
    await render();
    document.querySelector('.deck')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const t = s.today;
    if (t.n) {
      const hits = Object.values(t.per).filter(c => c.agree === 1).length;
      return `Revealed: you matched ${herName} on ${hits} of ${t.n}.`;
    }
    return 'Revealed. Nothing overlapped to compare today.';
  }

  // ── Model Guidance ───────────────────────────────────────────────────
  function modelPanel(f, entries, { you, sealed, herName, partner }) {
    const ownerName = f.ownerName;
    const herModel = partner ? 'Sweetheart Model' : `${you ? S.me.displayName : herName} Model`;
    const hisModel = partner ? 'Partner Model' : `${ownerName} Model`;
    const title = 'Model Guidance';

    if (!you && !f.subjectId) {
      return { title, aside: null, body: [h('p', { class: 'muted', text: `Once ${herName} joins, her own check-ins become the ${herModel} and your reads become the ${hisModel}. This panel compares the two.` })] };
    }

    const scoreDesire = partner && Models.desireOptIn(entries);
    const today = Dates.today();
    const s = Models.summary(entries, { today, scoreDesire });
    const COND = { green: ['Green', 'Favorable conditions', 'v-green'], yellow: ['Yellow', 'Some uncertainty', 'v-yellow'], red: ['Red', 'Stormy', 'v-red'] };
    const card = (name, sub, cond, sealedHere) => h('div', { class: 'model-card' },
      h('strong', { text: name }), h('div', { class: 'small muted', text: sub }),
      sealedHere ? h('div', { class: 'model-cond v-none', text: 'Sealed' })
        : h('div', { class: 'model-cond ' + (cond ? COND[cond][2] : 'v-none'), text: cond ? COND[cond][0] : 'No report' }),
      h('div', { class: 'small muted', text: sealedHere ? 'Report in, waiting for your call' : cond ? COND[cond][1] : 'Nothing logged today' }));

    const body = [
      h('div', { class: 'model-cards' },
        card(herModel, you ? 'Your check-ins' : 'Self-reported', s.her, sealed),
        card(hisModel, you ? `${ownerName}\u2019s reads` : 'Your reads', s.his, false)),
    ];

    // Today's agreement.
    if (!sealed && s.today.n) {
      const pct = Math.round(s.today.score * 100);
      const word = pct === 100 ? 'Agree' : pct >= 50 ? 'Mixed' : 'Split';
      const mark = a => a === 1 ? '\u2713' : a === 0.5 ? '\u2248' : '\u2717';
      body.push(h('div', {},
        h('div', { class: 'mini-head' }, h('strong', { text: 'Model agreement today' }), h('span', { class: 'small', text: `${pct}%, ${word}` })),
        h('div', { class: 'agree-bar' }, h('i', { style: `width:${pct}%` })),
        h('div', { class: 'verdicts' }, Object.entries(s.today.per).map(([fld, c]) => h('div', { class: 'verdict' },
          h('span', { class: 'verdict-mark a' + String(c.agree).replace('.', ''), text: mark(c.agree) }),
          h('span', { text: { mood: 'Mood', energy: 'Energy', desire: 'Desire', social: 'Social' }[fld] }),
          h('span', { class: 'small muted', text: `${you ? 'you' : 'her'}: ${Vocab.label(fld, c.her).toLowerCase()}, ${you ? ownerName : 'you'}: ${Vocab.label(fld, c.his).toLowerCase()}` }))))));
    }

    // Accuracy.
    const fmt = w => w ? `${Math.round(w.score * 100)}%` : '\u2013';
    body.push(h('div', { class: 'scores' },
      h('div', {}, h('div', { class: 'score-num', text: fmt(s.s7) }), h('div', { class: 'small muted', text: s.s7 ? `7 days, ${s.s7.days} scored` : '7 days' })),
      h('div', {}, h('div', { class: 'score-num', text: fmt(s.s30) }), h('div', { class: 'small muted', text: s.s30 ? `30 days, ${s.s30.days} scored` : '30 days' }))));
    if (s.series.some(p => p.score != null)) body.push(h('div', { html: Models.chart(s.series, chartWidth()) }));

    // Discussion.
    const lines = Models.discussion(sealed ? { ...s, hasHer: false } : s, { herModel, hisModel, partner });
    if (sealed) lines[0] = `The ${herModel} has reported and is sealed. The ${hisModel} must file before the comparison is released.`;
    body.push(h('div', { class: 'discussion' },
      h('strong', { text: 'Forecast discussion' }),
      ...lines.map(l => h('p', { text: l }))));

    const notes = [`The ${herModel} is always the authority. The score measures how closely the reads match, and only blind calls count.`];
    if (partner) notes.push(scoreDesire ? 'Desire is included in the comparison, by her choice.'
      : you ? 'Desire isn\u2019t part of the comparison. You can include it in Settings.'
            : `Desire isn\u2019t part of the comparison. Only ${herName} can include it.`);
    body.push(h('p', { class: 'small muted', text: notes.join(' ') }));
    return { title, aside: null, body };
  }

  function linkWithKey(params, raw) {
    const url = new URL(location.pathname, location.origin);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('w', Api.getBase());
    url.hash = 'k=' + Vault.fragmentKey(raw);
    return url.toString();
  }

  function linkBox(link, note) {
    const field = h('input', { type: 'text', readonly: true, value: link });
    const copy = h('button', { class: 'btn quiet', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(link); toast('Link copied'); }
      catch { field.select(); toast('Select and copy the link'); }
    } }, 'Copy');
    const share = navigator.share ? h('button', { class: 'btn quiet', type: 'button', onclick: async () => {
      try { await navigator.share({ title: 'Forecast', url: link }); } catch {}
    } }, 'Share') : null;
    return h('div', {}, h('div', { class: 'row' }, h('div', { class: 'grow' }, field), copy, share),
      h('p', { class: 'small muted', text: note }));
  }

  // Shown on a solo tab instead of the invite card.
  function soloNote(f) {
    const go = h('button', { class: 'btn quiet', type: 'button' }, `Invite ${f.label} instead`);
    go.onclick = () => busy(go, () => setSolo(f, false));
    return h('section', { class: 'sheet solo-note' },
      h('div', { class: 'row' }, h('span', { class: 'badge solo', text: 'Solo mode' }), h('strong', { text: `Not shared with ${f.label}` })),
      h('p', { class: 'small muted', text: `This forecast runs on the period starts and observations you log. Nothing is guessed from mood or energy: without a logged start, the dial waits for one. Patterns shows how your observations line up with ${f.label}’s cycle once a few starts are in.` }),
      h('p', { class: 'small muted', text: `If you invite ${f.label} later, everything you’ve marked Shared becomes visible to her. Only me entries stay private.` }),
      go);
  }

  async function setSolo(f, on) {
    if (!on && !confirm(`Turning off solo mode shows the invite card. If ${f.label} accepts an invite, everything you’ve marked Shared becomes visible to her. Continue?`)) return false;
    const r = await Api.settings(f.id, { ownerEnc: await sealOwner(f.id, ownOf(f, { solo: on })) });
    Object.assign(f, r.forecast); await decorate(f);
    resetDecks(); renderTabs(); await render();
    toast(on ? 'Solo mode on' : 'Solo mode off');
    return true;
  }

  function inviteCard(f) {
    const result = h('div');
    const make = h('button', { class: 'btn', type: 'button' }, f.hasPendingInvite ? 'Make a new invite link' : 'Create invite link');
    make.onclick = () => busy(make, async () => {
      const r = await Api.invite(f.id);
      f.hasPendingInvite = true;
      result.replaceChildren(linkBox(linkWithKey({ invite: r.token }, f.key.raw),
        `Works once and expires ${new Date(r.expiresAt).toLocaleDateString()}. The link holds the key to this forecast, so send it only to her. Making a new link cancels this one.`));
      renderTabs();
    });
    return h('section', { class: 'sheet' },
      h('h2', { text: `Invite ${f.label}` }),
      h('p', { class: 'muted', text: 'Send her the link. When she accepts, she can set day one of her cycle and log her own readings. She\u2019ll only ever see her own forecast and the notes you mark Shared.' }),
      f.hasPendingInvite ? h('p', { class: 'small', text: 'An invite is out and hasn\u2019t been accepted yet.' }) : null,
      make, result);
  }

  // ── subject ──────────────────────────────────────────────────────────
  function subjectView(f, entries) {
    const cycle = cycleOf(f, entries);
    const readings = readingsFor(entries, Dates.today(), S.me.id);
    const o = Advisory.forSubject({ cycle });
    return [
      hero(cycle, null, f, entries),
      h('section', { class: 'sheet' }, h('h2', { text: 'Your outlook' }), ...o.lines.map(l => h('p', { text: l }))),
      (() => { const st = entries.filter(e => e.kind === 'period').map(e => e.date);
        return deck('now', [
          { title: 'Today', aside: Dates.pretty(Dates.today()),
            body: todayCard(estimateReadings(entries, st, f, S.me.id), f.asksDesire, null, 'You', trendReadings(entries, st, f, S.me.id), Insights.todayNote(f.context, true)) },
          modelPanel(f, entries, { you: true, sealed: false, herName: S.me.displayName, partner: !!f.asksDesire }),
        ], { rotate: true }); })(),
      deck('ref', [hormonePanel(cycle, f, true), patternPanel(cycle, f, entries, f.asksDesire, true, 'You')]),
      (() => { const mine = myLatestToday(entries, 'subject'); return composer(Object.keys(mine).length ? 'Update today\u2019s check-in' : 'Today\u2019s check-in', readingForm({
        showDesire: f.asksDesire, peri: !!f.context?.perimenopause, prefill: mine, otherName: f.ownerName, defaultVis: 'shared',
        onSave: (fields, body, vis, date) => writeEntry(f, { kind: 'reading', date, fields, body }, vis),
      }), true); })(),
      composer('Add a note', noteForm({ otherName: f.ownerName, defaultVis: 'private',
        onSave: (body, vis, date) => writeEntry(f, { kind: 'note', date, body }, vis) })),
      composer('My period started', periodForm(d => writeEntry(f, { kind: 'period', date: d }, 'shared'))),
      timeline(f, entries),
    ];
  }


  // ── panel decks ──────────────────────────────────────────────────────
  // Two decks per forecast:
  //   now   Today and Model Guidance. Rotates every 10 seconds.
  //   ref   Hormones and Patterns. Manual only; both are for reading.
  //
  // A deck swaps its own contents in place, never re-rendering the page,
  // so rotation can't disturb anything being typed elsewhere. Its state
  // lives here, keyed by deck id, so a re-render (saving a reading, a poll)
  // picks up where it was. A page load always starts on the first panel.
  //
  // Rotation guardrails: a pause/play button and a progress bar; pauses on
  // hover, focus inside the deck, a finger on it, a hidden tab or an open
  // Settings sheet; stops for good on any manual navigation (until the next
  // load); never runs when the device asks for reduced motion.
  const ROTATE_MS = 10000;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const decks = {};    // id → { index, stopped, startedAt, hold, el, show }

  function deckState(id, rotate) {
    return decks[id] ||= { index: 0, stopped: !rotate || reducedMotion.matches, elapsed: 0, hold: { hover: false, focus: false, touch: false }, el: null, show: null };
  }
  function resetDecks() { for (const k in decks) delete decks[k]; }

  function deck(id, panels, { rotate = false } = {}) {
    const st = deckState(id, rotate);
    st.index = Math.min(st.index, panels.length - 1);
    const canRotate = rotate && !reducedMotion.matches;

    const title = h('h2'), aside = h('span', { class: 'small muted' });
    const body = h('div', { class: 'deck-body' });
    const dotBtns = panels.map((q, i) => h('button', {
      type: 'button', role: 'tab', 'aria-label': q.title, onclick: () => manual(i),
    }));
    const progress = h('div', { class: 'deck-progress', 'aria-hidden': 'true' }, h('i'));
    const playBtn = canRotate ? h('button', { class: 'deck-play', type: 'button', onclick: () => {
      st.stopped = !st.stopped;
      st.elapsed = 0;
      syncPlay();
    } }) : null;

    function syncPlay() {
      if (!playBtn) return;
      playBtn.textContent = st.stopped ? '\u25B6' : '\u275A\u275A';
      playBtn.setAttribute('aria-label', st.stopped ? 'Start rotating panels' : 'Pause rotating panels');
      el.classList.toggle('rotating', !st.stopped);
    }

    function show(i, dir = 0) {
      st.index = (i + panels.length) % panels.length;
      const p = panels[st.index];
      title.textContent = p.title;
      aside.textContent = p.aside || '';
      aside.hidden = !p.aside;
      body.className = 'deck-body' + (dir ? (dir > 0 ? ' in-right' : ' in-left') : '');
      body.replaceChildren(...[p.body].flat().filter(Boolean));
      dotBtns.forEach((b, j) => b.setAttribute('aria-selected', String(j === st.index)));
      st.elapsed = 0;
    }
    function manual(i, dir) {
      st.stopped = true;          // the person chose a panel; stop rotating
      syncPlay();
      show(i, dir ?? (i > st.index ? 1 : -1));
    }
    const go = d => manual(st.index + d, d);
    const arrow = (d, label, ch) => h('button', { class: 'deck-arrow', type: 'button', 'aria-label': label, onclick: () => go(d) }, ch);

    const el = h('section', { class: 'sheet deck', tabindex: '-1', 'aria-roledescription': 'carousel', 'data-deck': id },
      h('div', { class: 'deck-head' },
        arrow(-1, 'Previous panel', '\u2039'),
        h('div', { class: 'deck-title' }, title, aside),
        arrow(1, 'Next panel', '\u203A')),
      body,
      h('div', { class: 'deck-foot' },
        h('div', { class: 'deck-dots', role: 'tablist', 'aria-label': 'Panels' }, dotBtns),
        playBtn),
      canRotate ? progress : null);

    el.addEventListener('keydown', e => {
      if (e.target.closest('input, textarea')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    });
    el.addEventListener('mouseenter', () => { st.hold.hover = true; });
    el.addEventListener('mouseleave', () => { st.hold.hover = false; });
    // Focus on the deck's own controls doesn't hold it; focus on content does.
    el.addEventListener('focusin', e => { if (e.target !== el && !e.target.closest('.deck-head, .deck-foot')) st.hold.focus = true; });
    el.addEventListener('focusout', () => { st.hold.focus = false; });

    // Swipe: horizontal moves only, so vertical scrolling still works.
    let sx = 0, sy = 0, tracking = false;
    el.addEventListener('touchstart', e => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; tracking = true; st.hold.touch = true; }, { passive: true });
    el.addEventListener('touchend', e => {
      st.hold.touch = false;
      if (!tracking) return; tracking = false;
      const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
    }, { passive: true });

    const kept = st.elapsed;
    show(st.index);
    st.elapsed = kept;             // a re-render shouldn't restart the clock
    st.el = el; st.show = show; st.progress = progress.firstChild;
    syncPlay();
    return el;
  }

  /** Jump a deck to a panel and keep it there (used by the reveal). */
  function holdDeck(id, index) {
    const st = deckState(id, true);
    st.index = index; st.stopped = true;
  }

  // One clock for every rotating deck. Time only accrues while nothing is
  // holding the deck, so a pause picks up exactly where it left off.
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now(), dt = now - lastTick;
    lastTick = now;
    for (const st of Object.values(decks)) {
      if (!st.el || !st.el.isConnected || !st.progress) continue;
      const held = st.hold.hover || st.hold.focus || st.hold.touch || document.hidden || !$('overlay').hidden;
      if (st.stopped) { st.progress.style.width = '0%'; continue; }
      if (!held) st.elapsed += dt;
      st.progress.style.width = `${Math.min(100, (st.elapsed / ROTATE_MS) * 100)}%`;
      if (st.elapsed >= ROTATE_MS) st.show(st.index + 1, 1);
    }
  }, 200);

  // Inner width of a sheet, so charts draw at real pixel size.
  const chartWidth = () => Math.max(280, ($('main').clientWidth || 390) - 32 - 38);

  function hormonePanel(cycle, f, you) {
    const length = cycle?.length || f.cycleLength || 28, period = cycle?.period || f.periodLength || 5;
    const note = cycle && Advisory.hormoneNote(cycle.phase, you);
    const key = (color, label, dash) => h('span', { class: 'key' },
      h('i', { style: `border-top:3px ${dash ? 'dashed' : 'solid'} var(${color})` }), label);
    return {
      title: 'Hormones',
      aside: 'Typical pattern',
      body: [
        h('div', { html: Charts.hormones({ length, period, day: cycle && !cycle.late ? cycle.day : null, width: chartWidth(), context: f.context || {} }) }),
        h('div', { class: 'keys' }, key('--cold', 'Estrogen'), key('--calm', 'Progesterone'), key('--sun', 'LH', true)),
        note && !f.context?.hormonalBC ? h('p', { text: note }) : null,
        Insights.hormoneCaveat(f.context || {}, you) ? h('p', { class: 'callout', text: Insights.hormoneCaveat(f.context || {}, you) }) : null,
        ...Insights.hormoneSections(f.context || {}, { you, entries: [], starts: [], today: Dates.today() }).map(sec => h('details', { class: 'more' + (sec.tone === 'care' ? ' care' : '') },
          h('summary', { text: sec.title }),
          h('ul', {}, sec.list.map(t => h('li', { text: t }))))),
        h('p', { class: 'small muted', text: `Drawn for ${you ? 'your' : 'her'} ${length}-day cycle, with ovulation about 14 days before the next period. Shapes only: each hormone is scaled to its own peak, and real levels vary from person to person and cycle to cycle.` }),
      ],
    };
  }

  function patternPanel(cycle, f, entries, showDesire, you, name) {
    const length = cycle?.length || f.cycleLength || 28, period = cycle?.period || f.periodLength || 5;
    const starts = entries.filter(e => e.kind === 'period').map(e => e.date);
    const fields = ['mood', 'energy', ...(showDesire ? ['desire'] : []), 'social'];
    const charts = cycle ? Charts.pattern({ entries, starts, length, period, day: cycle.late ? null : cycle.day, next: cycle.next, fields, width: chartWidth(), table: f.typical }) : [];
    const ctx = f.context || {};
    const lengths = Insights.cycleLengths(starts, ctx, you);
    const recent = ctx.perimenopause ? Insights.recentSymptoms(entries, Dates.today()) : null;
    const extra = [];
    if (lengths) extra.push(h('div', { class: 'ins-block' }, h('strong', { text: 'Cycle lengths' }), ...lengths.map(t => h('p', { class: 'small', text: t }))));
    if (ctx.perimenopause) extra.push(h('div', { class: 'ins-block' }, h('strong', { text: 'Transition symptoms, last 30 days' }),
      h('p', { class: 'small', text: recent || 'None logged yet. The check-in includes night sweats, brain fog, joint aches, heavy flow, palpitations and feeling anxious.' })));
    const labels = { mood: 'Mood', energy: 'Energy', desire: 'Desire', social: 'Social' };
    const whose = you ? 'Yours' : f.isSolo ? 'Observed' : 'Hers';
    const compare = c => {
      if (!c.count) return 'No readings yet';
      const n = `${c.count} day${c.count > 1 ? 's' : ''}${c.cycles > 1 ? `, ${c.cycles} cycles` : ''}`;
      if (!c.verdict) return n;
      const parts = [['before', 'before ovulation'], ['after', 'after ovulation']]
        .filter(([k]) => c.verdict[k] != null && Math.abs(c.verdict[k]) >= 0.35)
        .map(([k, when]) => `${c.verdict[k] > 0 ? 'higher' : 'lower'} ${when}`);
      return parts.length ? `${n}. ${whose} runs ${parts.join(', ')}` : `${n}. ${whose} tracks close to typical`;
    };
    const total = charts.reduce((a, c) => a + c.count, 0);
    const tag = Insights.activeLabel(ctx);
    return {
      title: 'Patterns',
      aside: (you ? 'You vs typical' : f.isSolo ? 'Your observations vs typical' : `${name} vs typical`) + (tag.length ? ` for ${tag[0]}` : ''),
      body: cycle ? [
        h('div', { class: 'keys' },
          h('span', { class: 'key' }, h('i', { style: 'border-top:2px dashed var(--ink-2)' }), 'Typical'),
          h('span', { class: 'key' }, h('i', { style: 'border-top:3px solid var(--ink)' }), whose)),
        ...charts.map(c => h('div', { class: 'mini-chart' },
          h('div', { class: 'mini-head' }, h('strong', { text: labels[c.field] }), h('span', { class: 'small muted', text: compare(c) })),
          h('div', { html: c.svg }))),
        ...extra,
        h('p', { class: 'small muted', text: total
          ? 'Each dot is one day (several check-ins in a day are averaged), placed at the same point in the cycle it came from. The solid line is the average. Typical is the same general pattern the meters project from.'
          : `${you ? 'Your' : 'Her'} line appears here as readings are logged. Typical is the general pattern the meters project from.` }),
      ] : [h('p', { class: 'muted', text: 'Log a period start to see patterns across the cycle.' })],
    };
  }


  // ── hero dial ────────────────────────────────────────────────────────
  function hero(cycle, name, f = {}, entries = []) {
    const ctx = f.context || {};
    const text = h('div', { class: 'hero-text' });
    if (cycle) {
      const ph = Cycle.PHASES[cycle.phase];
      const note = Advisory.phaseNote(cycle.phase, !name, ctx);
      const starts = entries.filter(e => e.kind === 'period').map(e => e.date);
      const win = ctx.perimenopause && !cycle.late ? nextWindow(cycle, starts) : null;
      text.append(
        h('h1', { class: 'phase-name', text: ph.name }),
        h('p', { class: 'phase-note' }, h('strong', { text: note.front + '. ' }), note.meaning),
        h('p', { class: 'muted', text: `Day ${cycle.day} of about ${cycle.length}, since ${Dates.pretty(cycle.start)}` }),
        h('span', { class: 'next' }, icon('drop'),
          cycle.late ? `Predicted ${Dates.pretty(cycle.next)}, ${-cycle.daysToNext} days ago`
                     : win ? `Next period likely ${Dates.pretty(win.from, { month: 'short', day: 'numeric' })} to ${Dates.pretty(win.to, { month: 'short', day: 'numeric' })}`
                     : `Next period around ${Dates.pretty(cycle.next)}`));
    } else {
      text.append(
        h('h1', { class: 'phase-name', text: 'No cycle data yet' }),
        h('p', { class: 'muted', text: name
          ? `Log a period start, or wait for ${name} to set day one.`
          : 'Log the first day of your last period to start the forecast.' }));
    }
    const legend = h('div', { class: 'legend', 'aria-hidden': 'true' },
      [['--warm', 'Period'], ['--cold', 'Follicular'], ['--sun', 'Ovulation'], ['--occl', 'Luteal']]
        .map(([c, l]) => h('span', {}, h('i', { style: `background:var(${c})` }), l)));
    return h('section', { class: 'hero' }, h('div', {}, h('div', { html: dialSVG(cycle) }), cycle ? legend : null), text);
  }

  function dialSVG(c) {
    const R = 88, cx = 110, cy = 110, W = 20;
    const L = c ? c.length : 28;
    const pt = (day, r = R) => {
      const a = (day / L) * 2 * Math.PI - Math.PI / 2;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };
    const arc = (from, to, color) => {
      if (to <= from) return '';
      const [x1, y1] = pt(from), [x2, y2] = pt(to);
      const large = (to - from) / L > 0.5 ? 1 : 0;
      return `<path d="M${x1.toFixed(2)} ${y1.toFixed(2)} A${R} ${R} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}" fill="none" style="stroke:var(${color})" stroke-width="${W}"/>`;
    };
    let rings;
    if (c) {
      const P = c.period, ov = c.ovDay;
      rings = arc(0, P, '--warm') + arc(P, ov - 2, '--cold') + arc(ov - 2, ov + 1, '--sun')
            + arc(ov + 1, L - 5, '--occl') + arc(L - 5, L, '--sheet-2');
      // stripe the premenstrual stretch so it reads as "approaching"
      rings += `<path d="${(() => { const [a, b] = pt(L - 5), [x, y] = pt(L); return `M${a.toFixed(2)} ${b.toFixed(2)} A${R} ${R} 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`; })()}" fill="none" style="stroke:var(--occl)" stroke-width="${W}" stroke-dasharray="3 4"/>`;
    } else {
      rings = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" style="stroke:var(--sheet-2)" stroke-width="${W}"/>`;
    }
    let ticks = '';
    for (let d = 0; d < L; d++) {
      const [x1, y1] = pt(d, R - W / 2 - 3), [x2, y2] = pt(d, R - W / 2 - (d % 7 === 0 ? 10 : 6));
      ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" style="stroke:var(--ink-3)" stroke-width="1"/>`;
    }
    let needle = '', center;
    if (c) {
      const pos = Math.min(c.day - 0.5, L - 0.01);
      const deg = (pos / L) * 360;
      needle = `<g class="needle" style="transform-origin:${cx}px ${cy}px;transform:rotate(${deg.toFixed(1)}deg)">
        <path d="M${cx} ${cy - R + W / 2 + 12} L${cx - 6} ${cy - R + W / 2 + 2} L${cx + 6} ${cy - R + W / 2 + 2} Z" style="fill:var(--ink)"/>
        <circle cx="${cx}" cy="${cy - R}" r="9" style="fill:var(--sheet);stroke:var(--ink)" stroke-width="3.5"/></g>`;
      center = `<text x="${cx}" y="${cy - 18}" text-anchor="middle" font-size="13" style="fill:var(--ink-2)">cycle day</text>
        <text x="${cx}" y="${cy + 20}" text-anchor="middle" font-size="48" font-weight="700">${c.day}</text>
        <text x="${cx}" y="${cy + 42}" text-anchor="middle" font-size="13" style="fill:var(--ink-3)">of ~${L}</text>`;
    } else {
      center = `<text x="${cx}" y="${cy + 8}" text-anchor="middle" font-size="22" style="fill:var(--ink-3)">?</text>`;
    }
    return `<svg class="dial" viewBox="0 0 220 220" role="img" aria-label="${c ? `Cycle day ${c.day} of about ${c.length}` : 'No cycle data'}">${rings}${ticks}${center}${needle}</svg>`;
  }

  // ── today's gauges ───────────────────────────────────────────────────
  function gaugeSVG(level, estimate = false) {   // level: 0 low, 1 mid, 2 high, null none
    const seg = (a0, a1, color) => {
      const p = a => [50 + 40 * Math.cos(a), 52 - 40 * Math.sin(a)];
      const [x1, y1] = p(a0), [x2, y2] = p(a1);
      return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A40 40 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" style="stroke:var(${color})" stroke-width="9"/>`;
    };
    const gap = 0.06, t = Math.PI / 3;
    let s = seg(Math.PI, 2 * t + gap, '--warm') + seg(2 * t - gap, t + gap, '--sun') + seg(t - gap, 0, '--calm');
    if (level != null) {
      const a = Math.PI - (level * 2 + 1) * (Math.PI / 6);
      // An estimate gets a dashed, lighter needle; a logged reading a solid one.
      s += `<line x1="50" y1="52" x2="${(50 + 32 * Math.cos(a)).toFixed(1)}" y2="${(52 - 32 * Math.sin(a)).toFixed(1)}" style="stroke:var(${estimate ? '--ink-2' : '--ink'})" stroke-width="3" stroke-linecap="round"${estimate ? ' stroke-dasharray="4 4"' : ''}/>`;
    }
    s += '<circle cx="50" cy="52" r="4" style="fill:var(--ink)"/>';
    return `<svg viewBox="0 0 100 58" aria-hidden="true">${s}</svg>`;
  }

  const LEVEL = { rough: 0, okay: 1, good: 2, red: 0, yellow: 1, green: 2 };

  // est: result of estimateReadings(). herTag is 'her' on the owner's tab
  // once she has joined, so a logged value can say whose read it was.
  const TREND = {
    up:     { arrow: '\u2191', word: 'Rising',  cls: 'up' },
    down:   { arrow: '\u2193', word: 'Dipping', cls: 'down' },
    flat:   { arrow: '\u2192', word: 'Steady',  cls: 'flat' },
    sUp:    { arrow: '\u2197', word: 'Outgoing', cls: 'side' },
    sDown:  { arrow: '\u2198', word: 'Nesting', cls: 'side' },
  };
  function trendChip(field, t) {
    if (!t) return null;
    const k = t.dir === 0 ? 'flat' : field === 'social' ? (t.dir > 0 ? 'sUp' : 'sDown') : (t.dir > 0 ? 'up' : 'down');
    const T = TREND[k];
    return h('div', { class: `trend ${T.cls}`, title: 'Where this is heading over the next few days' },
      h('span', { 'aria-hidden': 'true', text: T.arrow }), h('span', { class: 'sr-hint', text: 'Next few days: ' }), T.word);
  }

  function todayCard(est, showDesire, herTag, name, trends = {}, tailored = null) {
    const m = est.meters;
    const note = r => {
      if (!r) return null;
      if (r.source === 'logged') {
        const time = r.at ? new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
        const upd = r.updates > 1;
        if (!herTag) return `${upd ? 'Updated' : 'Logged'} ${time}`.trim();
        if (r.by === 'subject') return `${upd ? 'Updated' : 'Logged'} by her, ${time}`;
        return `${upd ? 'Your update' : 'Your read'}, ${time}`;
      }
      if (r.source === 'previous') return `Previous ${r.cycles > 1 ? `${r.cycles} cycles` : 'cycle'}`;
      return 'Projected';
    };
    const shell = (r, visual, label, field) => h('div', { class: 'gauge' + (r && r.source !== 'logged' ? ' est' : '') },
      visual,
      h('div', { class: 'gauge-label', text: label }),
      h('div', { class: 'gauge-value ' + (r ? 'v-' + r.value : 'v-none'), text: r ? Vocab.label(field, r.value) : 'No reading' }),
      trendChip(field, trends[field]),
      r ? h('div', { class: 'gauge-by ' + r.source, text: note(r) }) : null);
    const g = (label, field) => {
      const r = m[field];
      return shell(r, h('span', { html: gaugeSVG(r ? LEVEL[r.value] : null, r && r.source !== 'logged') }), label, field);
    };
    const soc = m.social;
    const items = [g('Mood', 'mood'), g('Energy', 'energy')];
    if (showDesire) items.push(g('Desire', 'desire'));
    items.push(shell(soc, h('div', { class: 'soc-icon', 'aria-hidden': 'true',
      text: soc ? { home: '\u2302', either: '\u21C4', out: '\u2197' }[soc.value] : '\u2013' }), 'Social', 'social'));

    const sources = new Set(Object.values(m).map(r => r.source));
    let foot = null;
    const arrows = Object.keys(trends).length ? ' Arrows show where each meter is heading over the next few days.' : '';
    if (!est.cycle) foot = 'Log a period start and the meters will show projections for each day.';
    else if (sources.has('projected')) foot = `Projected values are broad tendencies for this phase, and people vary a lot. As ${name === 'You' ? 'you log' : `${name} logs`} readings, each meter switches to ${name === 'You' ? 'your' : 'her'} own previous cycles.`;
    else if (sources.has('previous')) foot = `Previous values come from the same point in ${name === 'You' ? 'your' : 'her'} earlier cycles.`;
    if (foot && est.cycle) foot += arrows;
    else if (!foot && arrows) foot = arrows.trim();
    if (tailored && est.cycle && Object.values(m).some(r => r.source === 'projected')) foot = `${tailored} ${foot || ''}`.trim();

    return h('div', { class: 'panel-body' },
      h('div', { class: 'gauges' }, items),
      est.symptoms.length
        ? h('div', { class: 'chips' }, est.symptoms.map(s => h('span', { class: 'chip static', text: Vocab.label('symptoms', s) })))
        : null,
      foot ? h('p', { class: 'small muted', text: foot }) : null);
  }

  // ── forms ────────────────────────────────────────────────────────────
  function composer(title, body, open = false) {
    return h('details', { class: 'composer sheet', open }, h('summary', { text: title }), body);
  }

  // Segmented control. Tapping the selected option clears it, so every
  // reading stays optional.
  function seg(options, onChange) {
    let value = null;
    const btns = options.map(([id, label]) => h('button', {
      type: 'button', 'aria-pressed': 'false',
      onclick: () => {
        value = value === id ? null : id;
        btns.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === value)));
        onChange?.(value);
      },
    }, label));
    const el = h('div', { class: 'seg', role: 'group' }, btns);
    el.getValue = () => value;
    el.setValue = v => { value = v; btns.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === v))); };
    return el;
  }

  function visControl(otherName, def) {
    const opts = otherName ? [['shared', `Share with ${otherName}`], ['private', 'Only me']]
                           : [['shared', 'Shared'], ['private', 'Only me']];
    const s = seg(opts);
    s.setValue(def);
    // Visibility is never empty: tapping the selected option keeps it.
    s.addEventListener('click', () => { if (!s.getValue()) s.setValue(def); });
    const wrap = h('div', { class: 'vis' }, s);
    wrap.getValue = () => s.getValue() || def;
    return wrap;
  }

  function dateInput() {
    return h('input', { type: 'date', value: Dates.today(), max: Dates.today(), 'aria-label': 'Date' });
  }

  function group(label, control) {
    return h('div', { class: 'field-group' }, h('span', { class: 'field-name', text: label }), control);
  }

  // `prefill` holds today's current values from this same person, so an
  // update is one tap: change what shifted and save. Later readings in a
  // day are updates; nothing earlier is overwritten.
  function readingForm({ showDesire, otherName, defaultVis, onSave, peri = false, prefill = {} }) {
    const mood = seg(Vocab.mood), energy = seg(Vocab.energy), desire = seg(Vocab.desire), social = seg(Vocab.social);
    const segs = { mood, energy, desire, social };
    const applyPrefill = () => { for (const k in segs) segs[k].setValue(prefill[k] || null); };
    applyPrefill();
    const picked = new Set();
    const symptomList = peri ? [...Vocab.symptoms, ...Vocab.periSymptoms] : Vocab.symptoms;
    const chips = h('div', { class: 'chips' }, symptomList.map(([id, label]) => h('button', {
      class: 'chip', type: 'button', 'aria-pressed': 'false',
      onclick: e => {
        picked.has(id) ? picked.delete(id) : picked.add(id);
        e.currentTarget.setAttribute('aria-pressed', String(picked.has(id)));
      },
    }, label)));
    const note = h('textarea', { placeholder: 'Anything else worth noting', maxlength: 2000 });
    const date = dateInput();
    // Prefilled values are today's; switching to another date starts blank.
    date.addEventListener('change', () => {
      if (date.value === Dates.today()) applyPrefill();
      else for (const k in segs) segs[k].setValue(null);
    });
    const vis = visControl(otherName, defaultVis);
    const updating = Object.keys(prefill).length > 0;
    const go = h('button', { class: 'btn', type: 'button' }, updating ? 'Save update' : 'Save readings');
    go.onclick = () => busy(go, async () => {
      const fields = {};
      if (mood.getValue()) fields.mood = mood.getValue();
      if (energy.getValue()) fields.energy = energy.getValue();
      if (showDesire && desire.getValue()) fields.desire = desire.getValue();
      if (social.getValue()) fields.social = social.getValue();
      if (picked.size) fields.symptoms = [...picked];
      if (!Object.keys(fields).length && !note.value.trim()) return toast('Pick at least one reading.');
      const sameAsBefore = (date.value || Dates.today()) === Dates.today() && updating
        && ['mood', 'energy', 'desire', 'social'].every(k => (fields[k] || null) === (prefill[k] || null))
        && !picked.size && !note.value.trim();
      if (sameAsBefore) return toast('Nothing changed since the last update.');
      const msg = await onSave(fields, note.value.trim() || null, vis.getValue(), date.value || Dates.today());
      [mood, energy, desire, social].forEach(s => s.setValue(null));
      picked.clear(); chips.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
      note.value = '';
      toast(typeof msg === 'string' ? msg : 'Readings saved');
    });
    return h('div', { class: 'composer-body', oninput: markDirty, onclick: markDirty },
      updating ? h('p', { class: 'small muted', text: 'Showing your latest values for today. Change what shifted and save; earlier readings stay in the log.' }) : null,
      group('Mood', mood), group('Energy', energy), showDesire ? group('Desire', desire) : null,
      group('Social battery', social), group('Symptoms', chips), note,
      h('div', { class: 'row' }, date, vis), go);
  }

  // A form someone has touched holds off background refreshes.
  function markDirty(e) { e.currentTarget.dataset.dirty = '1'; }

  function noteForm({ otherName, defaultVis, onSave }) {
    const body = h('textarea', { placeholder: 'Write a note', maxlength: 6000 });
    const date = dateInput();
    const vis = visControl(otherName, defaultVis);
    const go = h('button', { class: 'btn', type: 'button' }, 'Save note');
    go.onclick = () => busy(go, async () => {
      if (!body.value.trim()) return toast('Write something first.');
      await onSave(body.value.trim(), vis.getValue(), date.value || Dates.today());
      body.value = '';
      toast(vis.getValue() === 'private' ? 'Saved, only you can see it' : 'Note shared');
    });
    return h('div', { class: 'composer-body' }, body, h('div', { class: 'row' }, date, vis), go);
  }

  function periodForm(onSave) {
    const date = dateInput();
    const go = h('button', { class: 'btn', type: 'button' }, 'Save start date');
    go.onclick = () => busy(go, async () => {
      if (!date.value) return toast('Pick a date.');
      await onSave(date.value);
      toast('Cycle updated');
    });
    return h('div', { class: 'composer-body' },
      h('p', { class: 'small muted', text: 'Day one is the first day of bleeding. Period starts are always visible to both of you, since they drive the forecast.' }),
      h('div', { class: 'row' }, date, go));
  }

  // ── timeline ─────────────────────────────────────────────────────────
  function timeline(f, entries) {
    const me = S.me.id;
    const starts = entries.filter(e => e.kind === 'period').map(e => e.date);
    // What each person had reported earlier the same day, so a later
    // reading can show as an update: "Mood: good → rough".
    const prevOf = new Map(), running = new Map();
    entries.filter(e => e.kind === 'reading').sort((a, b) => a.createdAt - b.createdAt).forEach(e => {
      const k = `${e.date}|${e.authorId}`;
      const so = running.get(k);
      if (so) prevOf.set(e.id, { ...so });
      const next = { ...(so || {}) };
      for (const f of ['mood', 'energy', 'desire', 'social']) if (e.fields?.[f]) next[f] = e.fields[f];
      running.set(k, next);
    });
    const groups = new Map();
    for (const e of entries.filter(x => x.kind !== 'pref').slice(0, 120)) {
      if (!groups.has(e.date)) groups.set(e.date, []);
      groups.get(e.date).push(e);
    }
    const body = groups.size ? [...groups].map(([date, list]) => h('div', { class: 'day-group' },
      h('div', { class: 'day-head' }, h('span', { text: Dates.pretty(date) }),
        (() => { const c = Cycle.compute(starts, f, date); return c ? h('span', { class: 'small', text: `cycle day ${c.day}` }) : null; })()),
      ...list.map(e => entryRow(f, e, me, prevOf.get(e.id))))) : [h('p', { class: 'empty', text: 'Nothing logged yet.' })];
    return h('section', { class: 'sheet' }, h('h2', { text: 'Log' }), ...body);
  }

  function entryRow(f, e, me, prev = null) {
    const mine = e.authorId === me;
    const meta = h('div', { class: 'entry-meta' }, h('span', { text: authorName(f, e) }));
    if (e.kind === 'period') meta.append(h('span', { class: 'badge period' }, icon('drop'), 'Period started'));
    if (e.kind === 'reading' && e.authorRole === 'owner' && e.fields?.called) meta.append(h('span', { class: 'badge call', text: 'Blind call' }));
    if (e.kind === 'reading' && prev) meta.append(h('span', { class: 'badge update', text: 'Update' }));
    if (e.kind === 'reading' && e.createdAt) meta.append(h('span', { text: new Date(e.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }));
    else meta.append(e.visibility === 'private'
      ? h('span', { class: 'badge private' }, icon('lock'), 'Only you')
      : h('span', { class: 'badge shared' }, icon('eye'), 'Shared'));

    const del = mine ? h('button', { class: 'linky small', type: 'button', onclick: async ev => {
      if (!confirm('Delete this entry?')) return;
      await busy(ev.currentTarget, () => deleteEntry(f, e));
    } }, 'Delete') : h('span');

    let content = null;
    if (e.kind === 'reading') {
      const name = k => k === 'social' ? 'Social' : k[0].toUpperCase() + k.slice(1);
      const keys = ['mood', 'energy', 'desire', 'social'].filter(k => e.fields?.[k]);
      // On an update, show what moved; unchanged values are left out.
      const moved = prev ? keys.filter(k => prev[k] !== e.fields[k]) : keys;
      const parts = moved.map(k => prev?.[k]
        ? `${name(k)}: ${Vocab.label(k, prev[k]).toLowerCase()} \u2192 ${Vocab.label(k, e.fields[k]).toLowerCase()}`
        : `${name(k)}: ${Vocab.label(k, e.fields[k])}`);
      content = h('div', { class: 'entry-body' },
        parts.length ? h('div', { text: parts.join(', ') }) : null,
        e.fields?.symptoms?.length ? h('div', { class: 'chips', style: 'margin-top:6px' },
          e.fields.symptoms.map(s => h('span', { class: 'chip static', text: Vocab.label('symptoms', s) }))) : null,
        e.body ? h('div', { style: 'margin-top:6px', text: e.body }) : null);
    } else if (e.kind === 'note') {
      content = h('div', { class: 'entry-body', text: e.body || '' });
    }
    return h('div', { class: 'entry' }, meta, del, content);
  }

  // ── panels ───────────────────────────────────────────────────────────
  function openPanel(...kids) {
    const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true' }, ...kids);
    const scrim = h('div', { class: 'scrim', onclick: e => { if (e.target === scrim) closePanel(); } }, panel);
    $('overlay').replaceChildren(scrim);
    $('overlay').hidden = false;
    document.addEventListener('keydown', escClose);
  }
  function closePanel() {
    $('overlay').hidden = true;
    $('overlay').replaceChildren();
    document.removeEventListener('keydown', escClose);
  }
  const escClose = e => { if (e.key === 'Escape') closePanel(); };
  const panelHead = title => h('div', { class: 'sheet-head' }, h('h2', { text: title }),
    h('button', { class: 'linky', type: 'button', onclick: closePanel }, 'Done'));

  // ── creating a forecast ──────────────────────────────────────────────
  function relationSeg(value) {
    const s = seg([['partner', 'Partner'], ['family', 'Family'], ['friend', 'Friend']]);
    s.setValue(value);
    return s;
  }
  const sealShared = (f, shared) => Vault.seal(f.key.key, shared, `shared:${f.id}`);
  const sealOwner = (fid, own) => Vault.seal(S.dataKey, own, `owner:${fid}`);
  // The whole owner blob, so saving one field never drops another.
  const ownOf = (f, patch = {}) => ({ label: f.label, relation: f.relation, callFirst: f.callFirst !== false, solo: !!f.solo, ...patch });

  function openNewForecast() {
    const label = h('input', { type: 'text', placeholder: 'Wife, Sister, Jess', maxlength: 24 });
    const rel = relationSeg('partner');
    const soloBox = h('input', { type: 'checkbox' });
    const go = h('button', { class: 'btn', type: 'button' }, 'Create forecast');
    go.onclick = () => busy(go, async () => {
      if (!label.value.trim()) return toast('Give the tab a name.');
      const fid = uid(12);
      const relation = rel.getValue() || 'partner';
      const k = await Vault.newForecast(fid, S.dataKey);
      const r = await Api.createForecast({
        id: fid, kcv: k.kcv, wrappedKey: k.wrappedKey,
        sharedEnc: await Vault.seal(k.key, { ...DEFAULT_SHARED, asksDesire: relation === 'partner' }, `shared:${fid}`),
        ownerEnc: await sealOwner(fid, { label: label.value.trim(), relation, callFirst: true, solo: soloBox.checked }),
      });
      S.forecasts.push(await decorate(r.forecast));
      S.active = fid; Local.set('tab', fid);
      S.raw[fid] = new Map();
      closePanel(); renderTabs(); await render();
    });
    openPanel(panelHead('New forecast'),
      h('p', { class: 'muted', text: 'One forecast per person. The tab name is encrypted, so only you can see it.' }),
      group('Tab name', label), group('Relationship', rel),
      h('p', { class: 'small muted', text: 'Partner forecasts include the desire reading and the partner advisory. Family and friend forecasts leave those out.' }),
      h('label', { class: 'row small check' }, soloBox, h('span', {}, h('strong', { text: 'Solo mode' }),
        h('span', { class: 'muted', text: ' Track from what you log, without sending an invite. You can invite her later.' }))),
      go);
  }

  // ── settings ─────────────────────────────────────────────────────────
  function openSettings() {
    const f = activeForecast();
    const sections = [panelHead('Settings')];
    if (f) sections.push(f.role === 'owner' ? ownerSettings(f) : subjectSettings(f));
    sections.push(accountSettings());
    openPanel(...sections);
  }

  function cycleSettings(f) {
    if (f.locked) return [];
    const cl = h('input', { type: 'number', min: 18, max: 60, value: f.cycleLength });
    const pl = h('input', { type: 'number', min: 1, max: 12, value: f.periodLength });
    const go = h('button', { class: 'btn quiet', type: 'button' }, 'Save cycle settings');
    go.onclick = () => busy(go, async () => {
      const c = parseInt(cl.value, 10), p = parseInt(pl.value, 10);
      if (!(c >= 18 && c <= 60) || !(p >= 1 && p <= 12)) return toast('Cycle 18 to 60 days, period 1 to 12.');
      const shared = sharedOf(f, { cycleLength: c, periodLength: p });
      const r = await Api.settings(f.id, { sharedEnc: await sealShared(f, shared) });
      Object.assign(f, r.forecast); await decorate(f); await render(); toast('Saved');
    });
    return [
      h('div', { class: 'row' }, h('div', { class: 'grow' }, group('Typical cycle (days)', cl)), h('div', { class: 'grow' }, group('Period length (days)', pl))),
      h('p', { class: 'small muted', text: 'Once two or more period starts are logged, predictions use the logged average instead.' }),
      go,
    ];
  }

  // Either member can send the other an unlock link if they lose their key.
  function unlockLinkSection(f) {
    if (f.locked) return null;
    const other = f.role === 'owner' ? f.subjectName : f.ownerName;
    if (!other) return null;
    const out = h('div');
    const make = h('button', { class: 'btn quiet', type: 'button', onclick: () => {
      out.replaceChildren(linkBox(linkWithKey({ unlock: f.id }, f.key.raw),
        `Only works for ${other}, while they\u2019re signed in. It holds the key to this forecast, so send it only to them.`));
    } }, `Make an unlock link for ${other}`);
    return h('div', { style: 'margin-top:20px' },
      h('p', { class: 'small muted', text: `If ${other} gets a new device and loses their recovery key, this link reopens the forecast for them.` }),
      make, out);
  }


  // Life stage, per forecast. Saved in the shared blob (sealed with the
  // forecast key), so both people see and can change it.
  function contextSettings(f) {
    if (f.locked) return null;
    const you = f.role !== 'owner';
    const who = you ? 'you' : (f.subjectName || f.label);
    const ctx = f.context || {};
    const boxes = Insights.CONTEXTS.map(([id, label, hint]) => {
      const box = h('input', { type: 'checkbox' });
      box.checked = !!ctx[id];
      box.onchange = async () => {
        box.disabled = true;
        try {
          const next = { ...(f.context || {}), [id]: box.checked };
          const r = await Api.settings(f.id, { sharedEnc: await sealShared(f, sharedOf(f, { context: next })) });
          Object.assign(f, r.forecast); await decorate(f); await render();
          toast(box.checked ? `Tailored for ${label.toLowerCase()}` : `${label} removed`);
        } catch (e) { box.checked = !box.checked; toast(e.message); }
        finally { box.disabled = false; }
      };
      return h('label', { class: 'row small check ctx' }, box, h('span', {}, h('strong', { text: label }), h('span', { class: 'muted', text: ` ${hint}` })));
    });
    return h('div', { class: 'ctx-box', style: 'margin-top:20px' },
      h('strong', { text: you ? 'Your situation' : `${who}\u2019s situation` }),
      h('p', { class: 'small muted', text: `Tailors the forecast, meters, charts and check-in to anything that applies to ${who}. ${f.isSolo ? 'If you invite her later, she can see and change these too.' : `${you ? f.ownerName : 'She'} can see and change these too.`}` }),
      ...boxes);
  }

  // Only she can put desire into the model comparison. Stored as her own
  // entry, which the server stamps with her role, so it can't be set for her.
  function desireOptIn(f) {
    if (f.locked || !f.asksDesire) return null;
    const box = h('input', { type: 'checkbox' });
    plainEntries(f).then(r => { box.checked = Models.desireOptIn(r.entries); });
    box.onchange = async () => {
      box.disabled = true;
      try { await writeEntry(f, { kind: 'pref', date: Dates.today(), fields: { scoreDesire: box.checked } }, 'shared'); toast('Saved'); }
      catch (e) { box.checked = !box.checked; toast(e.message); }
      finally { box.disabled = false; }
    };
    return h('label', { class: 'row small check', style: 'margin-top:12px' }, box,
      h('span', {}, h('strong', { text: 'Include desire in Model Guidance' }),
        h('span', { class: 'muted', text: ` Off by default. When on, ${f.ownerName}\u2019s reads of your desire are scored against yours.` })));
  }

  function ownerSettings(f) {
    const parts = [h('h3', { text: f.label })];
    if (!f.locked) {
      const label = h('input', { type: 'text', value: f.label, maxlength: 24 });
      const rel = relationSeg(f.relation);
      const saveBtn = h('button', { class: 'btn quiet', type: 'button' }, 'Save tab');
      saveBtn.onclick = () => busy(saveBtn, async () => {
        const relation = rel.getValue() || f.relation;
        const r = await Api.settings(f.id, {
          ownerEnc: await sealOwner(f.id, ownOf(f, { label: label.value.trim() || f.label, relation })),
          sharedEnc: await sealShared(f, sharedOf(f, { asksDesire: relation === 'partner' })),
        });
        Object.assign(f, r.forecast); await decorate(f); renderTabs(); await render(); toast('Saved');
      });
      const cf = h('input', { type: 'checkbox' });
      cf.checked = f.callFirst !== false;
      cf.onchange = async () => {
        cf.disabled = true;
        try {
          const r = await Api.settings(f.id, { ownerEnc: await sealOwner(f.id, ownOf(f, { callFirst: cf.checked })) });
          Object.assign(f, r.forecast); await decorate(f); await render();
        } catch (e) { cf.checked = !cf.checked; toast(e.message); }
        finally { cf.disabled = false; }
      };
      const callFirst = h('label', { class: 'row small check', style: 'margin-top:16px' }, cf,
        h('span', {}, h('strong', { text: 'Make your call first' }),
          h('span', { class: 'muted', text: ' Hide her report for today until you’ve logged your own read. Reads made after seeing hers don’t count toward accuracy.' })));
      let soloRow = null;
      if (!f.subjectId) {
        const sb = h('input', { type: 'checkbox' });
        sb.checked = !!f.solo;
        sb.onchange = async () => {
          sb.disabled = true;
          try {
            if (sb.checked && f.hasPendingInvite) { await Api.cancelInvite(f.id); f.hasPendingInvite = false; }
            if (!(await setSolo(f, sb.checked))) sb.checked = !sb.checked;
          } catch (e) { sb.checked = !sb.checked; toast(e.message); }
          finally { sb.disabled = false; }
        };
        soloRow = h('label', { class: 'row small check', style: 'margin-top:16px' }, sb,
          h('span', {}, h('strong', { text: 'Solo mode' }),
            h('span', { class: 'muted', text: ` Track ${f.label} from what you log, without an invite.${f.hasPendingInvite ? ' Turning it on cancels the open invite.' : ''}` })));
      }
      parts.push(group('Tab name', label), group('Relationship', rel), saveBtn, soloRow, f.isSolo ? null : callFirst, contextSettings(f), ...cycleSettings(f), unlockLinkSection(f));
    }

    const danger = [];
    if (f.subjectId) {
      const rm = h('button', { class: 'btn danger', type: 'button' }, `Stop sharing with ${f.subjectName}`);
      rm.onclick = () => busy(rm, async () => {
        if (!confirm(`${f.subjectName} will lose access to this forecast. What she already shared stays here. Continue?`)) return;
        await Api.remove(f.id);
        f.subjectId = null; f.subjectName = null;
        closePanel(); renderTabs(); await render(); toast('Sharing ended');
      });
      danger.push(rm);
    } else if (f.hasPendingInvite) {
      const c = h('button', { class: 'btn quiet', type: 'button' }, 'Cancel the open invite');
      c.onclick = () => busy(c, async () => { await Api.cancelInvite(f.id); f.hasPendingInvite = false; closePanel(); renderTabs(); await render(); toast('Invite cancelled'); });
      danger.push(c);
    }
    const del = h('button', { class: 'btn danger', type: 'button' }, 'Delete this forecast');
    del.onclick = () => busy(del, async () => {
      if (!confirm('This permanently deletes every entry on this forecast, for both of you. Continue?')) return;
      await destroyForecast(f);
      closePanel(); await afterRemoval('Forecast deleted');
    });
    danger.push(del);
    parts.push(h('div', { style: 'display:grid;gap:10px;margin-top:20px' }, danger));
    return h('section', { class: 'sheet' }, ...parts);
  }

  function subjectSettings(f) {
    const erase = check('Also erase everything I shared');
    const leave = h('button', { class: 'btn danger', type: 'button' }, `Stop sharing with ${f.ownerName}`);
    leave.onclick = () => busy(leave, async () => {
      const msg = erase.checked()
        ? `Everything you wrote here will be deleted and ${f.ownerName} will lose access to your cycle. They won\u2019t be notified. Continue?`
        : `${f.ownerName} will stop receiving anything new from you, and won\u2019t be notified. What you already shared stays with them. Continue?`;
      if (!confirm(msg)) return;
      await leaveForecast(f, erase.checked());
      closePanel(); await afterRemoval('You\u2019ve stopped sharing');
    });
    return h('section', { class: 'sheet' },
      h('h3', { text: `Shared with ${f.ownerName}` }),
      desireOptIn(f), contextSettings(f), ...cycleSettings(f), unlockLinkSection(f),
      h('div', { style: 'margin-top:20px;display:grid;gap:10px' }, erase, leave));
  }

  async function destroyForecast(f) {
    let cur;
    for (let i = 0; i < 500; i++) { const r = await Api.destroy(f.id, cur); if (!r.more) break; cur = r.cursor; }
  }
  async function leaveForecast(f, erase) {
    let cur;
    for (let i = 0; i < 500; i++) { const r = await Api.leave(f.id, erase, cur); if (!r.more) break; cur = r.cursor; }
  }
  async function afterRemoval(msg) {
    S.forecasts = S.forecasts.filter(x => x.id !== S.active);
    delete S.raw[S.active];
    Vault.cacheDelete(cacheKey(S.active));
    S.active = S.forecasts[0]?.id || null; Local.set('tab', S.active || ''); resetDecks();
    renderTabs();
    if (S.active) await loadCached(S.active);
    await render(); toast(msg);
    if (S.active) syncInBackground(S.active);
  }

  // ── account ──────────────────────────────────────────────────────────
  function accountSettings() {
    const gbox = h('div');
    const sec = h('section', { class: 'sheet' }, h('h3', { text: `Signed in as ${S.me.displayName}` }));

    if (S.me.hasGoogle) sec.append(h('p', { class: 'small muted', text: 'Google is linked for signing in. Only an unreadable fingerprint of it is stored.' }));
    else {
      sec.append(h('p', { class: 'small muted', text: 'Optional: link Google so you can sign in without typing your recovery key. A new device will still ask for the key once.' }), gbox);
      renderGoogle(gbox, 'link');
    }

    const rekey = h('button', { class: 'btn quiet', type: 'button' }, 'Make a new recovery key');
    rekey.onclick = () => busy(rekey, async () => {
      if (!confirm('Your current recovery key will stop working. Continue?')) return;
      const id = await Vault.rewrapIdentity(S.dataKey);
      const r = await Api.rekey({ loginSecret: id.loginSecret, wrappedDataKey: id.wrappedDataKey });
      S.me = r.person;
      closePanel();
      gateShowRecovery(id.recoveryText, () => { $('gate').hidden = true; $('app').hidden = false; }, 'Your new recovery key. The old one no longer works.');
    });

    const exp = h('button', { class: 'btn quiet', type: 'button' }, 'Download my data');
    exp.onclick = () => busy(exp, exportData);

    const delAcct = h('button', { class: 'btn danger', type: 'button' }, 'Delete my account');
    delAcct.onclick = () => busy(delAcct, deleteAccount);

    sec.append(
      h('div', { style: 'display:grid;gap:10px;margin-top:8px' }, rekey, exp,
        h('button', { class: 'btn quiet', type: 'button', onclick: () => {
          if (confirm('Signing out also removes your key from this device. You\u2019ll need your recovery key to sign back in here. Continue?')) signOut();
        } }, 'Sign out'),
        delAcct));
    return sec;
  }

  async function signOut() {
    try { await Api.signOut(); } catch {}
    if (S.me) { await Vault.forgetDataKey(S.me.id).catch(() => {}); await Vault.cacheClear(S.me.id); }
    await Vault.cacheDelete('me');
    Local.set('session', ''); Local.set('tab', '');
    cleanUrl();
    location.reload();
  }

  async function exportData() {
    const out = { exportedAt: new Date().toISOString(), nickname: S.me.displayName, forecasts: [] };
    for (const f of S.forecasts) {
      if (f.locked) { out.forecasts.push({ name: tabName(f), locked: true }); continue; }
      await inFlight[f.id]?.catch(() => {});
      await refresh(f.id, true);
      const { entries } = await plainEntries(f);
      out.forecasts.push({
        name: tabName(f), role: f.role,
        cycleLength: f.cycleLength, periodLength: f.periodLength,
        entries: entries.map(e => ({ date: e.date, kind: e.kind, visibility: e.visibility, author: authorName(f, e),
          ...(e.fields && Object.keys(e.fields).length ? { fields: e.fields } : {}), ...(e.body ? { body: e.body } : {}) })),
      });
    }
    download(`forecast-${Dates.today()}.json`, JSON.stringify(out, null, 2));
  }

  async function deleteAccount() {
    const owned = S.forecasts.filter(f => f.role === 'owner').length;
    const joined = S.forecasts.length - owned;
    if (!confirm(`This deletes your account${owned ? `, ${owned} forecast${owned > 1 ? 's' : ''} you created (for everyone on them)` : ''}${joined ? `, and everything you shared on ${joined} forecast${joined > 1 ? 's' : ''} you joined` : ''}. It can\u2019t be undone. Continue?`)) return;
    if (prompt(`Type your nickname, ${S.me.displayName}, to confirm.`) !== S.me.displayName) return toast('Nickname didn\u2019t match. Nothing was deleted.');
    toast('Deleting\u2026');
    for (const f of S.forecasts) f.role === 'owner' ? await destroyForecast(f) : await leaveForecast(f, true);
    await Api.deleteAccount();
    await Vault.forgetDataKey(S.me.id).catch(() => {});
    await Vault.cacheClear(S.me.id); await Vault.cacheDelete('me');
    Local.set('session', ''); Local.set('tab', '');
    location.reload();
  }

  // ── keep current ─────────────────────────────────────────────────────
  async function tick() {
    if (document.hidden || !S.active || !$('overlay').hidden || $('app').hidden) return;
    if (typingNow()) return;
    try {
      const changed = await refresh(S.active);
      if (changed || S.stale) { S.stale = false; await render(); }
    } catch {}
  }
  setInterval(tick, 60000);
  // Charts are drawn at real pixel width, so redraw them when that changes.
  let resizeTimer, lastWidth = 0;
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const w = $('main')?.clientWidth || 0;
      if (Math.abs(w - lastWidth) > 24 && !$('app').hidden) { lastWidth = w; render(); }
    }, 200);
  });
  document.addEventListener('visibilitychange', tick);

  boot();
})();
