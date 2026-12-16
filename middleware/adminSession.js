'use strict';
const session = require('express-session');
const { randomBytes } = require('node:crypto');

const IDLE = 30 * 60 * 1000;
const NAVIGATION = 5000;
const name = 'admin.sid';

module.exports = function adminSession({ secret, secure, now = Date.now }) {
  const cookie = session({
    name, secret, resave:false, saveUninitialized:false,
    cookie:{ httpOnly:true, sameSite:'lax', secure, path:'/' }
  });
  // Like express-session's MemoryStore, this registry belongs to this process.
  // A late response saving a stale session cannot recreate its login here.
  const logins = new Map();
  const deadline = state => Math.min(state.last + IDLE, state.closing || Infinity);
  function remove(id) {
    const state = logins.get(id);
    if (state) clearTimeout(state.timer);
    logins.delete(id);
  }
  function schedule(id, state, store) {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      if (logins.get(id) !== state) return;
      if (now() < deadline(state)) return schedule(id,state,store);
      remove(id);
      store.destroy(id, () => {});
    }, Math.max(1,deadline(state)-now()));
    state.timer.unref();
  }
  function guard(req,res,next) {
    res.set('Cache-Control','private, no-store');
    const id = req.sessionID;
    const state = logins.get(id);
    const loggedIn = req.session.isAdmin || req.session.isCashier;
    const signal = req.path === '/session-event';
    req.endAdminSession = () => {
      remove(req.sessionID);
      res.clearCookie(name,{ path:'/', httpOnly:true, sameSite:'lax', secure });
    };
    req.beginAdminSession = async () => {
      const lang = req.session.lang;
      remove(id);
      await new Promise((resolve,reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
      req.session.lang = lang;
      const fresh = {last:now(), tabs:new Set(), key:randomBytes(18).toString('hex')};
      logins.set(req.sessionID, fresh);
      schedule(req.sessionID, fresh, req.sessionStore);
    };
    if (loggedIn && (!state || now() >= deadline(state))) {
      req.endAdminSession();
      return req.session.destroy(err => {
        if (err) return next(err);
        if (signal || req.path.startsWith('/api/') || req.method !== 'GET') {
          return res.status(401).json({error:'Sesi berakhir. Silakan login kembali.'});
        }
        res.redirect('/admin/login');
      });
    }
    if (signal) {
      if (!loggedIn || !state) return res.sendStatus(401);
      const {event,tab,key} = req.body || {};
      if (req.method !== 'POST' || key !== state.key || typeof tab !== 'string' ||
          !/^[a-z0-9-]{8,64}$/i.test(tab)) return res.sendStatus(403);
      if (event === 'leave') {
        if (state.tabs.delete(tab) && !state.tabs.size) {
          // pagehide also fires on reload and navigation within the portal.
          state.closing = now()+NAVIGATION;
          schedule(id,state,req.sessionStore);
        }
      } else if (event === 'open' || event === 'activity' || event === 'check') {
        if (event === 'open' || event === 'activity') {
          state.tabs.add(tab);
          state.closing = 0;
          if (event === 'open') schedule(id,state,req.sessionStore);
        } else if (!state.tabs.has(tab)) return res.sendStatus(409);
        if (event === 'activity') {
          state.last = now();
          schedule(id,state,req.sessionStore);
        }
      } else return res.sendStatus(400);
      return res.json({remaining:state.last + IDLE - now()});
    }
    if (loggedIn) {
      const send = res.send;
      res.send = function(body) {
        if (typeof body === 'string' && /<head(?:\s[^>]*)?>/i.test(body) &&
            (!res.get('Content-Type') || res.get('Content-Type').startsWith('text/html')) &&
            !res.get('Content-Disposition') && /<html[\s>]/i.test(body)) {
          body = body.replace(/<head(?:\s[^>]*)?>/i, head => head +
            '<script src="/js/admin-session.js" data-session="' + state.key + '"></script>');
        }
        return send.call(this,body);
      };
    }
    next();
  }
  return {cookie,guard};
};
