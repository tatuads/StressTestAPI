// Autoteste do gerador de carga: sobe um mock local das 3 APIs e mede se esta maquina
// consegue sustentar o TPS desejado sem se tornar o gargalo do teste.
// Uso: npm run selftest -- [tpsPorApi=500] [duracaoSeg=30] [latenciaMockMs=300]
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Runner } from '../lib/runner.js';
import { AuthSet } from '../lib/auth.js';
import { DEFAULT_APIS } from '../lib/request.js';
import { loadMassa } from '../lib/massa.js';
import { DEFAULT_LIMITS } from '../lib/apis.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [tps = 500, dur = 30, mockLat = 300] = process.argv.slice(2).map(Number);
const APIS = ['geographicAddress', 'serviceQualification', 'appointment'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stresstest-selftest-'));

// Mock em processos separados; HTTPS (como o APIM real) quando houver openssl
let proto = 'http'; let certDir = '-';
if (!process.env.SELFTEST_HTTP) try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem')], { stdio: 'ignore' });
  proto = 'https'; certDir = tmp;
} catch { /* sem openssl: HTTP */ }
const port = 20000 + Math.floor(Math.random() * 20000);
const mock = fork(path.join(ROOT, 'tools', 'selftest-mock.mjs'), [String(port), String(mockLat), certDir], { stdio: 'ignore' });
await new Promise((ok, ko) => { mock.on('message', ok); mock.on('exit', () => ko(new Error('mock nao subiu'))); });
const baseUrl = `${proto}://127.0.0.1:${port}`;
// certificado autoassinado do mock local: confianca restrita a este processo de autoteste

const massa = await loadMassa(process.env.MASSA_FILE || path.join(ROOT, 'fonte', 'MassaTestePerfomance2.xlsx'));
const fakeTok = AuthSet.fixed(APIS, { Authorization: 'Bearer x' }, { appid: 'selftest', identity: 'selftest' });
const plan = {
  name: 'selftest', description: '', baseUrl, apis: APIS, mode: 'fixed', modeParams: { tps, durationSec: dur },
  stages: [{ tps, durationSec: dur, label: `Autoteste ${tps} TPS` }], targetTps: tps, maxInFlight: 5000, insecureTls: proto === 'https',
  criteria: { functionalRules: [], slaP95ByApi: {}, timeoutMs: 10000, slaP95Ms: 100000, maxErrorPct: 100, minAchievedPct: 0, stopOnFail: false, abortErrorPct: 0 },
  apiDefs: Object.fromEntries(DEFAULT_APIS.filter((a) => APIS.includes(a.id)).map((a) => [a.id, a])),
};

console.log(`Autoteste do gerador: ${APIS.length} APIs x ${tps} TPS = ${APIS.length * tps} req/s por ${dur}s | mock ${proto.toUpperCase()} latencia ~${mockLat} ms | CPUs: ${os.cpus().length}`);
const runner = new Runner({ testsDir: tmp, getData: () => ({ rows: massa.all, columns: massa.columns, source: { id: 'selftest', name: 'massa do autoteste', file: massa.file, sheet: '' } }), getLimits: () => DEFAULT_LIMITS });
const cpu0 = process.cpuUsage(); const t0 = Date.now();
let peakRss = 0; let peakInflight = 0;
const id = await runner.start(plan, fakeTok);
await new Promise((ok) => {
  const iv = setInterval(() => {
    const s = runner.status();
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    peakInflight = Math.max(peakInflight, s.inflight || 0);
    process.stdout.write(`\r  ${s.elapsedSec}s  em voo=${s.inflight}  `);
    if (!s.running) { clearInterval(iv); ok(); }
  }, 1000);
});
const wall = (Date.now() - t0) / 1000;
const cpu = process.cpuUsage(cpu0);
const cores = os.cpus().length;
const cpuPct = ((cpu.user + cpu.system) / 1e6 / wall) * 100 / cores; // % da maquina (todas as threads)
const res = JSON.parse(fs.readFileSync(path.join(tmp, `${id}.json`), 'utf8'));
mock.kill();
fs.rmSync(tmp, { recursive: true, force: true });

const st = res.stages[0];
console.log('\n');
let ok = true;
for (const a of APIS) {
  const x = st.apis[a];
  const tl = res.timeline[a].slice(1, dur - 1).map((b) => b.sent);
  const minSec = tl.length ? Math.min(...tl) : 0;
  const good = x.successTps >= tps * 0.98 && x.skipped === 0 && x.errorPct <= 0.1;
  ok = ok && good;
  console.log(`  ${a.padEnd(22)} enviado ${String(x.sent).padStart(6)}  sucesso ${x.successTps} TPS (${x.achievedPct}%)  menor segundo ${minSec}  erros ${x.errorPct}%  p95 ${x.latency.p95} ms  ${good ? 'OK' : 'FALHOU'}`);
}
const lag = st.loopDelayP99;
const lagOk = lag != null && lag < 50;
const cpuOk = cpuPct < 60;
ok = ok && lagOk && cpuOk;
console.log(`\n  Atraso do gerador (event loop p99): ${lag} ms ${lagOk ? 'OK (< 50 ms)' : 'ALTO: o gerador atrasou disparos'}`);
console.log(`  CPU do gerador: ${cpuPct.toFixed(0)}% da maquina (${cores} nucleos, ${res.generator.workers} threads de disparo) ${cpuOk ? 'OK (< 60%)' : 'ALTO: a maquina esta perto do limite'}`);
console.log(`  Memoria (pico RSS): ${(peakRss / 1048576).toFixed(0)} MB | pico de requisicoes em voo: ${peakInflight}`);
console.log(`\n  RESULTADO: ${ok ? 'APROVADO - esta maquina sustenta a carga; o gargalo medido sera do ambiente testado.' : 'REPROVADO - reduza o TPS combinado ou use uma maquina mais forte.'}`);
console.log('  Observacao: o autoteste nao mede VPN, WAF nem link de internet.');
process.exit(ok ? 0 : 1);
