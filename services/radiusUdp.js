'use strict';
const {createHmac} = require('node:crypto');
const {performance} = require('node:perf_hooks');

// A retransmitted Access-Request must get the same decision and authenticator.
// The key covers the full datagram, NAS address/port and current shared secret.
module.exports = function radiusUdp(logger) {
  const cache = new Map();
  const blank = () => ({received:0, sent:0, retries:0, invalid:0, signatures:0, failures:0, maxMs:0});
  let counters = {Auth:blank(), Accounting:blank()};

  function handle(socket,label,msg,peer,{secret,source},handler) {
    const stats = counters[label];
    const started = performance.now();
    stats.received++;
    stats.lastIp=peer.address;
    stats.source=source;
    stats.lastAt=new Date().toISOString();
    const invalidSignature=()=>{
      stats.signatures++;
      stats.lastInvalid={ip:peer.address,source,at:stats.lastAt};
    };
    const key = label === 'Auth' ? peer.address+':'+peer.port+':'+
      createHmac('sha256',secret).update(msg).digest('hex') : null;
    const entry = key && cache.get(key);
    const repeated = entry && entry.expires > started;
    let responded = false;
    const reply = packet => {
      if (responded) return;
      responded = true;
      if (key && !repeated) {
        if (cache.size >= 2048) cache.delete(cache.keys().next().value);
        cache.set(key,{packet,expires:performance.now()+5000});
      }
      socket.send(packet,peer.port,peer.address,err=>{
        stats.maxMs = Math.max(stats.maxMs, Math.ceil(performance.now()-started));
        if (err) {
          stats.failures++;
          logger.error('[RADIUS] '+label+' UDP gagal dikirim: '+err.message);
        } else stats.sent++;
      });
    };
    try {
      if (repeated) {
        stats.retries++;
        return reply(entry.packet);
      }
      if (entry) cache.delete(key);
      handler(msg,{...peer,reply,invalidSignature},secret);
      if (!responded) stats.invalid++;
    } catch (err) {
      stats.failures++;
      logger.error('[RADIUS] '+label+' gagal diproses: '+err.message);
    }
  }
  function reset() {
    cache.clear();
    counters = {Auth:blank(), Accounting:blank()};
  }
  return {handle,reset,stats:()=>counters};
};
