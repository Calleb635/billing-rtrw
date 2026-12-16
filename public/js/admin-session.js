(() => {
  'use strict';
  const key = document.currentScript.dataset.session;
  const tab = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  const body = event => new URLSearchParams({event,tab,key});
  let timer, trailing, last = 0, hidden = false, ended = false, generation = 0;
  function login() {
    ended = true;
    document.documentElement.style.visibility = 'hidden';
    location.replace('/admin/login');
  }
  async function notify(event) {
    if (ended || hidden) return;
    const seq = ++generation;
    if (event === 'activity') last = Date.now();
    const started = Date.now();
    try {
      const response = await fetch('/admin/session-event', {
        method:'POST', body:body(event), keepalive:true, cache:'no-store'
      });
      if (seq !== generation || hidden) return;
      if (!response.ok || response.redirected) return login();
      const {remaining} = await response.json();
      if (seq !== generation || hidden) return;
      if (!(remaining > 0)) return login();
      clearTimeout(timer);
      document.documentElement.style.visibility = '';
      timer = setTimeout(() => {
        document.documentElement.style.visibility = 'hidden';
        notify('check');
      }, Math.max(100,remaining - (Date.now()-started)));
    } catch {
      if (seq !== generation || hidden) return;
      clearTimeout(timer);
      document.documentElement.style.visibility = 'hidden';
      timer = setTimeout(() => notify('open'),3000);
    }
  }
  function activity(event) {
    if (!event.isTrusted || document.hidden || ended || hidden) return;
    clearTimeout(trailing);
    if (Date.now()-last >= 10000) notify('activity');
    else trailing = setTimeout(() => notify('activity'),10000 - (Date.now()-last));
  }
  for (const event of ['pointerdown','pointermove','keydown','wheel','touchstart','input']) {
    window.addEventListener(event,activity,{capture:true,passive:true});
  }
  window.addEventListener('pagehide', () => {
    hidden = true;
    generation++;
    clearTimeout(timer);
    clearTimeout(trailing);
    document.documentElement.style.visibility = 'hidden';
    if (!ended) navigator.sendBeacon('/admin/session-event',body('leave'));
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      hidden = false;
      notify('open');
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !hidden) notify('check');
  });
  notify('open');
})();
