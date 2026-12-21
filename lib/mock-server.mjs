// Mock local das APIs para o MODO DE ENSAIO. Roda em processos separados (cluster) para nao
// disputar CPU com o gerador. Configuracao recebida em JSON no argumento 2; porta no argumento 1.
// Comportamento por API: latencia base, capacidade (acima dela a latencia cresce e surgem 5xx),
// rate limit por minuto (429), 412 EC008 no agendamento, retry simulado do APIM (+3s) e
// enderecos de Manaus (CEP 69...) mais lentos, para exercitar o ranking de consultas lentas.
import cluster from 'node:cluster';
import http from 'node:http';

const port = Number(process.argv[2]);
const cfg = JSON.parse(process.argv[3] || '{}');
const WORKERS = 4;

if (cluster.isPrimary) {
  let ready = 0;
  const workers = [];
  let acc = {};          // contagem total do segundo corrente (todas as threads)
  for (let i = 0; i < WORKERS; i++) {
    const w = cluster.fork();
    workers.push(w);
    w.on('message', (msg) => {
      if (msg === 'up') { if (++ready === WORKERS) process.send?.('ready'); return; }
      if (msg && msg.c) for (const k in msg.c) acc[k] = (acc[k] || 0) + msg.c[k];
    });
  }
  // a cada segundo, informa aos workers a taxa real total por API
  setInterval(() => {
    const rate = acc; acc = {};
    for (const w of workers) { try { w.send({ rate }); } catch { /* encerrando */ } }
  }, 1000);
  process.on('disconnect', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
} else {
  let pending = {};     // contagem local ainda nao enviada ao processo principal
  let rate = {};        // taxa total do ultimo segundo, por API (todas as threads)
  const perMin = {};    // contador do rate limit por minuto (total do minuto = local x WORKERS)
  process.on('message', (msg) => { if (msg && msg.rate) rate = msg.rate; });
  setInterval(() => { process.send({ c: pending }); pending = {}; }, 200);
  const apiOf = (url) => (url.startsWith('/geographicAddressManagement') ? 'geographicAddress'
    : url.startsWith('/serviceQualificationManagement') ? 'serviceQualification'
      : url.startsWith('/appointment') ? 'appointment' : null);
  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const srv = http.createServer((req, res) => {
    // o gerador informa a API no header (vale tambem para APIs cadastradas pela tela)
    const api = req.headers['x-stresstest-api'] || apiOf(req.url);
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!api) return send(res, 404, { code: '404', reason: 'Resource not found' });
      pending[api] = (pending[api] || 0) + 1;
      const r = rate[api] || 0;
      const minKey = `${api}|${Math.floor(Date.now() / 60000)}`;
      perMin[minKey] = (perMin[minKey] || 0) + WORKERS;
      if (cfg.rateLimitPerMin > 0 && perMin[minKey] > cfg.rateLimitPerMin) {
        return send(res, 429, { statusCode: 429, message: 'Rate limit is exceeded. Try again in 5 seconds.' });
      }
      const cap = cfg.capacityTps || 300;
      const over = Math.max(0, (r - cap) / cap);
      let lat = (cfg.latencyMs || 150) * (0.6 + 0.8 * Math.random()) * (1 + over * 4);
      if (api === 'appointment') lat *= 3; // agendamento e naturalmente mais lento
      if (/postcode=69/.test(req.url)) lat += 600;
      const p5xx = (cfg.err5xxPct || 0) / 100 + Math.min(0.5, over);
      setTimeout(() => {
        if (Math.random() < p5xx) {
          // retry do APIM: parte das falhas vira sucesso apos +3s (o cliente so ve a lentidao)
          if (cfg.retrySim && Math.random() < 0.5) {
            return setTimeout(() => send(res, 200, [{ id: '1', streetNr: '10', note: 'retry' }]), 3000);
          }
          return send(res, 503, { code: '503', message: 'Backend unavailable' });
        }
        if (api === 'appointment' && Math.random() < (cfg.ec008Pct || 0) / 100) {
          return send(res, 412, { code: 412, message: 'EC008', reason: 'Nao foi possivel retornar os Slots para o periodo solicitado' });
        }
        const big = /postcode=69/.test(req.url);
        send(res, 200, big
          ? Array.from({ length: 200 }, (_, i) => ({ id: String(i), streetNr: '10', complement: `BLOCO ${i} APTO ${i}` }))
          : [{ id: '1', streetNr: '10', complement: 'BLOCO A' }]);
      }, lat);
    });
  });
  srv.keepAliveTimeout = 60000;
  srv.listen(port, '127.0.0.1', () => process.send('up'));
}
