// Modo de ensaio: mock local + credencial ficticia. Nada e enviado ao provedor de token nem ao APIM.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AuthSet } from './auth.js';

const MOCK_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mock-server.mjs');

export const MOCK_DEFAULTS = { latencyMs: 150, capacityTps: 600, err5xxPct: 0, rateLimitPerMin: 0, ec008Pct: 10, retrySim: true };

export function normalizeMockCfg(c = {}) {
  const n = (v, d, min, max) => { const x = Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : d; };
  return {
    latencyMs: Math.round(n(c.latencyMs, MOCK_DEFAULTS.latencyMs, 1, 30000)),
    capacityTps: Math.round(n(c.capacityTps, MOCK_DEFAULTS.capacityTps, 1, 100000)),
    err5xxPct: n(c.err5xxPct, MOCK_DEFAULTS.err5xxPct, 0, 100),
    rateLimitPerMin: Math.round(n(c.rateLimitPerMin, MOCK_DEFAULTS.rateLimitPerMin, 0, 10000000)),
    ec008Pct: n(c.ec008Pct, MOCK_DEFAULTS.ec008Pct, 0, 100),
    retrySim: c.retrySim !== false,
  };
}

export class MockManager {
  constructor() { this.proc = null; this.url = null; this.cfgKey = null; this.cfg = null; }

  get running() { return !!this.proc; }

  async start(cfg) {
    const key = JSON.stringify(cfg);
    if (this.proc && this.cfgKey === key) return this.url;
    this.stop();
    const port = 39000 + Math.floor(Math.random() * 1000);
    const p = fork(MOCK_SCRIPT, [String(port), key], { stdio: 'ignore' });
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('Mock do ensaio não subiu em 10s.')), 10000);
      p.once('message', () => { clearTimeout(t); ok(); });
      p.once('exit', () => { clearTimeout(t); ko(new Error('Mock do ensaio encerrou ao iniciar.')); });
    });
    p.on('exit', () => { if (this.proc === p) { this.proc = null; this.url = null; } });
    this.proc = p;
    this.cfgKey = key;
    this.cfg = cfg;
    this.url = `http://127.0.0.1:${port}`;
    return this.url;
  }

  stop() {
    if (this.proc) { try { this.proc.kill(); } catch { /* ja saiu */ } }
    this.proc = null;
    this.url = null;
    this.cfgKey = null;
  }
}

// Credencial ficticia para todas as APIs, sem chamar nenhum provedor de token
export function fakeAuth(apis) {
  return AuthSet.fixed(apis, { Authorization: 'Bearer ensaio' }, {
    profileId: null, profileName: 'Ensaio (mock local)', type: 'none', typeLabel: 'Ensaio', identity: 'ensaio (mock local)',
    appid: 'ensaio (mock local)', azp: null, roles: [], expiresAt: null,
  });
}
