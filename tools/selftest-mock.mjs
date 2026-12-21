// Mock HTTPS/HTTP usado pelo autoteste; roda em processos separados (cluster) para nao
// disputar CPU com o gerador. Argumentos: porta latenciaMs certDir|-
import cluster from 'node:cluster';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';

const [port, lat, certDir] = process.argv.slice(2);
const WORKERS = 4;
if (cluster.isPrimary) {
  let ready = 0;
  for (let i = 0; i < WORKERS; i++) cluster.fork().on('message', () => { if (++ready === WORKERS) process.send?.('ready'); });
  process.on('disconnect', () => process.exit(0));
} else {
  const handler = (req, res) => {
    req.resume();
    req.on('end', () => setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('[{"id":"1","streetNr":"10","complement":"BLOCO A APTO 101"}]');
    }, Number(lat) * (0.5 + Math.random())));
  };
  const srv = certDir !== '-'
    ? https.createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, handler)
    : http.createServer(handler);
  srv.keepAliveTimeout = 60000;
  srv.listen(Number(port), '127.0.0.1', () => process.send('up'));
}
