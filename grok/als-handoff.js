/* Hand the current 聚光 login to the classroom window opened by this page. */
(() => {
  'use strict';
  const link = document.getElementById('als-classroom');
  if (!link) return;
  const registeredHost = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/;
  const noncePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const fixed = new URL('als/', document.baseURI);
  let origin = '', checkedAt = 0, resolving, classroom;

  function freshOrigin() {
    return Date.now() - checkedAt < 30000 ? origin : '';
  }

  function resolveOrigin() {
    if (freshOrigin()) return Promise.resolve(origin);
    if (resolving) return resolving;
    const config = window.QUIZMARIO_CONFIG;
    if (!config) return Promise.resolve('');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    resolving = fetch(config.SUPABASE_URL + '/rest/v1/rpc/als_student_origin_v1', {
      headers: {apikey: config.SUPABASE_ANON_KEY}, credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer', signal: abort.signal
    }).then(async response => {
      if (!response.ok) return '';
      const candidate = await response.json();
      if (typeof candidate !== 'string' || !registeredHost.test(candidate)) return '';
      origin = candidate;
      checkedAt = Date.now();
      return origin;
    }).catch(() => '').finally(() => {
      clearTimeout(timer);
      resolving = undefined;
    });
    return resolving;
  }

  function belongsToChild(source, child) {
    try { return !!source && !!child && !child.closed && source.top === child; }
    catch (_) { return false; }
  }

  function fixedAccount(source, child, origin) {
    if (origin !== fixed.origin) return false;
    try {
      const page = new URL(child.location.href);
      return page.origin === fixed.origin && page.pathname === fixed.pathname &&
        child.document.getElementById('account')?.contentWindow === source;
    } catch (_) { return false; }
  }

  link.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey ||
        event.metaKey || event.shiftKey || !window.__QM_ENTRY_AUTH_READY) return;
    const target = new URL(link.href);
    if (target.origin !== fixed.origin || target.pathname !== fixed.pathname) return;
    const child = window.open(target.href, '_blank');
    if (!child) return;
    classroom = child;
    event.preventDefault();
  });

  window.addEventListener('message', async event => {
    const {data, source} = event;
    const child = classroom;
    if (data?.type !== 'als:ready' || typeof data.nonce !== 'string' ||
        !noncePattern.test(data.nonce) || !belongsToChild(source, child)) return;
    const direct = fixedAccount(source, child, event.origin);
    if (!direct && !registeredHost.test(event.origin)) return;
    try {
      if (!direct && event.origin !== await resolveOrigin()) return;
      const requestOwner = window.__QM_ENTRY_OWNER;
      if (!requestOwner || !window.__QM_ENTRY_AUTH_READY || window.__QM_ENTRY_REDIRECTING) return;
      const result = await window.QuizMarioCloudClient.client().auth.getSession();
      const session = result.data?.session;
      if (classroom !== child || !belongsToChild(source, child) || requestOwner !== window.__QM_ENTRY_OWNER ||
          !window.__QM_ENTRY_AUTH_READY || window.__QM_ENTRY_REDIRECTING || result.error) return;
      if (direct ? !fixedAccount(source, child, event.origin) : event.origin !== freshOrigin()) return;
      const token = session?.user?.id === requestOwner && session.access_token;
      source.postMessage(token
        ? {type: 'quizmario:als-session', nonce: data.nonce, access_token: token}
        : {type: 'quizmario:als-signed-out', nonce: data.nonce}, event.origin);
    } catch (_) { /* Keep the classroom's connection retry available. */ }
  });

})();
