// Sign-in page: sends the email and password (or an API key) to the Librimmich web server, which checks them with Immich.
import { language, languages, setLanguage, t } from '../js/i18n.js';

(function () {
  const $ = (id) => document.getElementById(id);
  const languageSelect = $('language');
  languageSelect.replaceChildren(...languages.map(({ code, name }) => {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = name;
    option.selected = language === code;
    return option;
  }));
  languageSelect.onchange = async (e) => {
    try { await setLanguage(e.target.value); }
    catch (error) { $('msg').textContent = error.message; }
  };
  // people who signed in on this device before: tap one to fill in their email
  const KEY = 'librimmich.recentAccounts';
  const recent = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
  for (const r of recent().slice(0, 5)) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'who';
    const av = document.createElement('span'); av.textContent = (r.name || r.email).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    const tx = document.createElement('span'); const nm = document.createElement('b'); nm.textContent = r.name || r.email; const em = document.createElement('small'); em.textContent = r.email;
    tx.append(nm, em); b.append(av, tx);
    b.onclick = () => { if (byKey) $('swap').click(); $('email').value = r.email; $('password').value = ''; $('password').focus(); document.querySelectorAll('.who').forEach((x) => x.classList.toggle('on', x === b)); };
    $('recent').append(b);
  }
  let byKey = false;
  $('swap').onclick = () => {
    byKey = !byKey;
    $('by-account').hidden = byKey; $('by-key').hidden = !byKey;
    $('email').required = $('password').required = !byKey; $('key').required = byKey;
    $('lead').textContent = t(byKey ? 'Sign in with an Immich API key' : 'Sign in with your Immich account');
    $('swap').textContent = t(byKey ? 'Use email and password instead' : 'Use an API key instead');
    $('msg').textContent = '';
    (byKey ? $('key') : $('email')).focus();
  };
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    $('go').disabled = true; $('go').textContent = t('Signing in…'); $('msg').textContent = '';
    try {
      const body = byKey ? { apiKey: $('key').value.trim() } : { email: $('email').value.trim(), password: $('password').value };
      const res = await fetch('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'librimmich' }, body: JSON.stringify(body) });
      if (res.ok) {
        try { const u = await res.clone().json(); if (u.email) localStorage.setItem(KEY, JSON.stringify([{ email: u.email, name: u.name || '' }, ...recent().filter((x) => x.email !== u.email)].slice(0, 5))); } catch { /* storage unavailable */ }
        location.replace('/'); return;
      }
      let msg = ''; try { msg = (await res.json()).message || ''; } catch { /* no body */ }
      $('msg').textContent = msg || t(`Sign-in failed (${res.status}).`);
    } catch { $('msg').textContent = t('Could not reach the server. Check your connection.'); }
    $('go').disabled = false; $('go').textContent = t('Sign in');
  };
})();
