// What goes wrong in a free-form page, told to the session that wrote it: a script that throws,
// a promise nobody caught, a request the page's security policy blocked, a file that did not load.
// The server puts this after the runtime in the agent's HTML only (server.ts), before any of the
// page's own scripts, and passes each report on once per version (the /_error route).
(() => {
  'use strict';
  const meta = document.querySelector('meta[name="pi-artifact"]');
  if (!meta || meta.dataset.historical === 'true') return;
  const { id, version } = meta.dataset;
  const LIMIT = 8;
  const seen = new Set();
  let waiting = [], timer;

  /** A file of this artifact by its own path; anything else by its whole address, without the token. */
  const named = file => {
    try {
      const url = new URL(file, location.href);
      if (url.origin !== location.origin) return url.origin + url.pathname;
      return url.pathname.startsWith(`/a/${id}/`) ? url.pathname.slice(`/a/${id}/`.length) || 'index.html' : url.pathname;
    } catch {
      return String(file);
    }
  };
  const where = (file, line, column) => (file ? ` (${named(file)}${line ? `:${line}${column ? `:${column}` : ''}` : ''})` : '');

  function report(text) {
    text = String(text).replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!text || seen.has(text) || seen.size >= LIMIT) return;
    seen.add(text);
    waiting.push(text);
    clearTimeout(timer);
    // Errors come in bursts as a page loads: one report for the burst.
    timer = setTimeout(() => {
      const errors = waiting;
      waiting = [];
      fetch(`/a/${id}/_error`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Pi-Version': version }, body: JSON.stringify({ errors }) }).catch(() => {});
    }, 700);
  }

  window.addEventListener('error', event => {
    if (event instanceof ErrorEvent) return report(`${event.message}${where(event.filename, event.lineno, event.colno)}`);
    const element = event.target;
    const source = element?.src || element?.href;
    if (source && element.tagName) report(`<${element.tagName.toLowerCase()}> could not load ${named(source)}`);
  }, true);
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    report(`Unhandled promise rejection: ${reason?.stack?.split('\n')[0] || reason?.message || reason}`);
  });
  document.addEventListener('securitypolicyviolation', event => {
    report(`Blocked by the page's security policy (${event.effectiveDirective}): ${event.blockedURI || 'inline'}. External requests need capabilities.network.`);
  });
})();
