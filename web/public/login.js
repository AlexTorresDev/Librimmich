// Sign-in page: sends the email and password (or an API key) to the Librimmich web server, which checks them with Immich.
(function () {
  const $ = (id) => document.getElementById(id);
  let byKey = false;
  $('swap').onclick = () => {
    byKey = !byKey;
    $('by-account').hidden = byKey; $('by-key').hidden = !byKey;
    $('email').required = $('password').required = !byKey; $('key').required = byKey;
    $('lead').textContent = byKey ? 'Sign in with an Immich API key' : 'Sign in with your Immich account';
    $('swap').textContent = byKey ? 'Use email and password instead' : 'Use an API key instead';
    $('msg').textContent = '';
    (byKey ? $('key') : $('email')).focus();
  };
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    $('go').disabled = true; $('go').textContent = 'Signing in…'; $('msg').textContent = '';
    try {
      const body = byKey ? { apiKey: $('key').value.trim() } : { email: $('email').value.trim(), password: $('password').value };
      const res = await fetch('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'librimmich' }, body: JSON.stringify(body) });
      if (res.ok) { location.replace('/'); return; }
      let msg = ''; try { msg = (await res.json()).message || ''; } catch { /* no body */ }
      $('msg').textContent = msg || `Sign-in failed (${res.status}).`;
    } catch { $('msg').textContent = 'Could not reach the server. Check your connection.'; }
    $('go').disabled = false; $('go').textContent = 'Sign in';
  };
})();
