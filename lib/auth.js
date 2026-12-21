// Perfis de autenticacao. O perfil guarda apenas configuracao nao secreta (tipo, token URL, client ID,
// usuario, nome de header, APIs suportadas). Os segredos sao fornecidos a cada uso, ficam so em memoria
// durante o teste/roteiro e nunca sao gravados em disco, no relatorio, no CSV ou no roteiro salvo.
import crypto from 'node:crypto';
import { decodeJwt } from './token.js';

export const AUTH_TYPES = {
  oauth2_client_credentials: {
    label: 'OAuth2 client credentials',
    desc: 'Client ID e secret trocados por um token no endpoint de token (Entra ID, Keycloak, Auth0, Okta...).',
    fields: ['tokenUrl', 'clientId', 'scope', 'audience', 'clientAuth'],
    secrets: ['clientSecret'],
    token: true,
  },
  oauth2_password: {
    label: 'OAuth2 password (usuário e senha)',
    desc: 'Usuário e senha trocados por um token (grant password / ROPC). Comum em APIs legadas.',
    fields: ['tokenUrl', 'clientId', 'scope', 'audience', 'clientAuth', 'username'],
    secrets: ['password', 'clientSecretOptional'],
    token: true,
  },
  oauth2_client_certificate: {
    label: 'OAuth2 com certificado (private_key_jwt)',
    desc: 'O client assina um JWT com o certificado em vez de usar secret (Entra ID sem secret).',
    fields: ['tokenUrl', 'clientId', 'scope', 'audience'],
    secrets: ['assertionCert', 'assertionKey', 'assertionKeyPassphrase'],
    token: true,
  },
  basic: {
    label: 'Basic (usuário e senha)',
    desc: 'Header Authorization: Basic base64(usuário:senha) em cada requisição.',
    fields: ['username'],
    secrets: ['password'],
  },
  api_key: {
    label: 'API Key',
    desc: 'Valor fixo em um header (ex.: Ocp-Apim-Subscription-Key, x-api-key) ou parâmetro de query.',
    fields: ['apiKeyIn', 'apiKeyName'],
    secrets: ['apiKey'],
  },
  bearer: {
    label: 'Bearer token fixo',
    desc: 'Token colado manualmente, sem renovação automática.',
    fields: [],
    secrets: ['bearerToken'],
  },
  none: {
    label: 'Sem autenticação',
    desc: 'Nenhuma credencial é enviada.',
    fields: [],
    secrets: [],
  },
};

// Segredos: o que a tela pede na hora. optional = pode ficar em branco; file = aceita upload de arquivo PEM.
export const SECRET_FIELDS = {
  clientSecret: { label: 'Client secret', input: 'password' },
  clientSecretOptional: { label: 'Client secret (se o client exigir)', input: 'password', optional: true, key: 'clientSecret' },
  password: { label: 'Senha', input: 'password' },
  apiKey: { label: 'Valor da API key', input: 'password' },
  bearerToken: { label: 'Token', input: 'textarea' },
  assertionCert: { label: 'Certificado (PEM)', input: 'pem' },
  assertionKey: { label: 'Chave privada (PEM)', input: 'pem' },
  assertionKeyPassphrase: { label: 'Senha da chave (se houver)', input: 'password', optional: true },
  mtlsCert: { label: 'Certificado cliente mTLS (PEM)', input: 'pem' },
  mtlsKey: { label: 'Chave privada mTLS (PEM)', input: 'pem' },
  mtlsPassphrase: { label: 'Senha da chave mTLS (se houver)', input: 'password', optional: true },
};

const ENTRA_DEFAULT = {
  tokenUrl: 'https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token',
  scope: 'api://<client-id-da-api>/.default',
};
export const PROFILE_TEMPLATE = {
  name: 'Entra ID - APIM', type: 'oauth2_client_credentials', clientAuth: 'body', ...ENTRA_DEFAULT,
};

const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const RESERVED_HEADERS = new Set(['host', 'content-length', 'content-type', 'connection', 'transfer-encoding']);

// Lista de segredos que um perfil exige (tipo + mTLS + headers extras marcados como secretos)
export function requiredSecrets(p) {
  const out = AUTH_TYPES[p.type].secrets.map((s) => ({ id: s, ...SECRET_FIELDS[s] }));
  if (p.mtls) for (const s of ['mtlsCert', 'mtlsKey', 'mtlsPassphrase']) out.push({ id: s, ...SECRET_FIELDS[s] });
  for (const h of p.extraHeaders || []) if (h.secret) out.push({ id: `header:${h.name}`, label: `Valor do header ${h.name}`, input: 'password' });
  return out;
}

function str(v, max = 500) { return String(v ?? '').trim().slice(0, max); }

// O perfil vale para a API se ela estiver marcada ou se for de uma aplicacao marcada inteira
// (inclusive APIs criadas depois na aplicacao). appOf: api -> id da aplicacao.
export function supports(p, api, appOf = () => null) {
  if ((p.apis || []).includes(api)) return true;
  const app = appOf(api);
  return !!app && (p.apps || []).includes(app);
}

// Valida e normaliza um perfil vindo da tela. apiKeys: APIs existentes; appIds: aplicacoes existentes.
export function sanitizeProfile(b, apiKeys, appIds = []) {
  const type = str(b.type, 60);
  const def = AUTH_TYPES[type];
  if (!def) throw new Error('Tipo de autenticação inválido.');
  const name = str(b.name, 80);
  if (!name) throw new Error('Informe o nome do perfil.');
  const apis = [...new Set(Array.isArray(b.apis) ? b.apis : [])].filter((a) => apiKeys.includes(a));
  const apps = [...new Set(Array.isArray(b.apps) ? b.apps : [])].filter((a) => appIds.includes(a));
  if (!apis.length && !apps.length) throw new Error('Marque pelo menos uma API ou domínio que o perfil suporta.');
  const p = { name, type, description: str(b.description, 300), apis, apps };
  const f = new Set(def.fields);
  if (f.has('tokenUrl')) {
    p.tokenUrl = str(b.tokenUrl, 500);
    if (!/^https?:\/\/[^\s/]+/.test(p.tokenUrl)) throw new Error('Token URL inválida.');
  }
  if (f.has('clientId')) {
    p.clientId = str(b.clientId, 200);
    if (!p.clientId) throw new Error('Informe o client ID.');
  }
  if (f.has('scope')) p.scope = str(b.scope, 500);
  if (f.has('audience')) p.audience = str(b.audience, 500);
  if (f.has('clientAuth')) p.clientAuth = b.clientAuth === 'basic' ? 'basic' : 'body';
  if (f.has('username')) {
    p.username = str(b.username, 200);
    if (!p.username) throw new Error('Informe o usuário.');
  }
  if (f.has('apiKeyIn')) p.apiKeyIn = b.apiKeyIn === 'query' ? 'query' : 'header';
  if (f.has('apiKeyName')) {
    p.apiKeyName = str(b.apiKeyName, 100);
    if (!p.apiKeyName) throw new Error('Informe o nome do header ou parâmetro da API key.');
    if (p.apiKeyIn === 'header' && !HEADER_RE.test(p.apiKeyName)) throw new Error('Nome de header da API key inválido.');
  }
  p.mtls = b.mtls === true;
  p.extraHeaders = (Array.isArray(b.extraHeaders) ? b.extraHeaders : []).slice(0, 20).map((h, i) => {
    const hn = str(h.name, 100);
    if (!HEADER_RE.test(hn)) throw new Error(`Header extra ${i + 1}: nome inválido.`);
    if (RESERVED_HEADERS.has(hn.toLowerCase())) throw new Error(`Header extra ${i + 1}: ${hn} é controlado pelo gerador.`);
    const secret = h.secret === true;
    return { name: hn, secret, value: secret ? '' : str(h.value, 2000) };
  }).filter((h) => h.name);
  return p;
}

// Segredos de um perfil, validados. Nunca devolve nem registra os valores.
function readSecrets(p, given = {}) {
  const out = {};
  for (const s of requiredSecrets(p)) {
    const key = s.key || s.id;
    const v = String(given[key] ?? given[s.id] ?? '');
    if (!v.trim() && !s.optional) throw new Error(`Perfil "${p.name}": informe ${s.label.toLowerCase()}.`);
    out[key] = v.trim() ? (s.input === 'pem' || s.input === 'textarea' ? v.trim() : v) : '';
  }
  return out;
}

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }

// JWT de cliente assinado com o certificado (RFC 7523 / Entra ID client assertion)
function clientAssertion(p, sec) {
  let cert;
  try { cert = new crypto.X509Certificate(sec.assertionCert); } catch { throw new Error(`Perfil "${p.name}": certificado PEM inválido.`); }
  let key;
  try { key = crypto.createPrivateKey({ key: sec.assertionKey, passphrase: sec.assertionKeyPassphrase || undefined }); } catch { throw new Error(`Perfil "${p.name}": chave privada inválida ou senha da chave incorreta.`); }
  if (!cert.checkPrivateKey(key)) throw new Error(`Perfil "${p.name}": a chave privada não corresponde ao certificado.`);
  const der = cert.raw;
  const header = {
    alg: 'RS256', typ: 'JWT',
    x5t: b64url(crypto.createHash('sha1').update(der).digest()),
    'x5t#S256': b64url(crypto.createHash('sha256').update(der).digest()),
  };
  const now = Math.floor(Date.now() / 1000);
  const claims = { aud: p.tokenUrl, iss: p.clientId, sub: p.clientId, jti: crypto.randomUUID(), nbf: now - 30, iat: now, exp: now + 300 };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = crypto.sign('sha256', Buffer.from(data), key);
  return `${data}.${b64url(sig)}`;
}

// Provedor de credencial de um perfil: gera/renova o token quando o tipo usa OAuth2 e monta
// os headers, a query e as opcoes de TLS que o worker aplica em cada requisicao.
export class AuthProvider {
  constructor(profile, secrets) {
    this.p = structuredClone(profile);
    this.sec = readSecrets(this.p, secrets);
    this.isToken = !!AUTH_TYPES[this.p.type].token;
    this.token = this.p.type === 'bearer' ? this.sec.bearerToken.replace(/^Bearer\s+/i, '') : null;
    this.expiresAt = this.isToken ? 0 : Infinity;
    this.pending = null;
    this.lastError = null;
    this.refreshCount = 0;
    if (this.p.mtls) {
      try {
        const cert = new crypto.X509Certificate(this.sec.mtlsCert);
        const key = crypto.createPrivateKey({ key: this.sec.mtlsKey, passphrase: this.sec.mtlsPassphrase || undefined });
        if (!cert.checkPrivateKey(key)) throw new Error('a chave privada não corresponde ao certificado');
      } catch (e) {
        throw new Error(`Perfil "${this.p.name}": mTLS inválido (${e.message.includes('corresponde') ? e.message : 'certificado ou chave PEM inválidos, ou senha da chave incorreta'}).`);
      }
    }
  }

  async fetchToken() {
    const p = this.p;
    const body = new URLSearchParams();
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    if (p.type === 'oauth2_client_credentials') body.set('grant_type', 'client_credentials');
    if (p.type === 'oauth2_password') {
      body.set('grant_type', 'password');
      body.set('username', p.username);
      body.set('password', this.sec.password);
    }
    if (p.type === 'oauth2_client_certificate') {
      body.set('grant_type', 'client_credentials');
      body.set('client_id', p.clientId);
      body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      body.set('client_assertion', clientAssertion(p, this.sec));
    } else if (p.clientAuth === 'basic' && this.sec.clientSecret) {
      headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(this.sec.clientSecret)}`).toString('base64')}`;
    } else {
      body.set('client_id', p.clientId);
      if (this.sec.clientSecret) body.set('client_secret', this.sec.clientSecret);
    }
    if (p.scope) body.set('scope', p.scope);
    if (p.audience) body.set('audience', p.audience);
    const res = await fetch(p.tokenUrl, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try { const j = JSON.parse(text); msg = `${j.error}: ${(j.error_description || '').split('\n')[0]}`; } catch { /* texto bruto */ }
      throw new Error(`Perfil "${p.name}": falha ao gerar token (HTTP ${res.status}): ${msg.slice(0, 400)}`);
    }
    let j;
    try { j = JSON.parse(text); } catch { throw new Error(`Perfil "${p.name}": resposta do endpoint de token não é JSON.`); }
    if (!j.access_token) throw new Error(`Perfil "${p.name}": resposta do endpoint de token sem access_token.`);
    this.token = j.access_token;
    this.expiresAt = Date.now() + (Number(j.expires_in) || 3599) * 1000;
    this.refreshCount++;
    this.lastError = null;
    return this.token;
  }

  async get() {
    if (!this.isToken) return this.token;
    if (this.token && Date.now() < this.expiresAt - 5 * 60 * 1000) return this.token;
    if (!this.pending) this.pending = this.fetchToken().finally(() => { this.pending = null; });
    return this.pending;
  }

  // Renovacao em segundo plano: chamada periodicamente pelo runner.
  ensureFresh() {
    if (!this.isToken || Date.now() < this.expiresAt - 5 * 60 * 1000 || this.pending) return;
    this.get().catch((e) => { this.lastError = e.message; });
  }

  // Headers e query aplicados em cada requisicao
  material() {
    const p = this.p;
    const headers = {};
    const query = {};
    for (const h of p.extraHeaders || []) headers[h.name] = h.secret ? (this.sec[`header:${h.name}`] || '') : h.value;
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (p.type === 'basic') headers.Authorization = `Basic ${Buffer.from(`${p.username}:${this.sec.password}`).toString('base64')}`;
    if (p.type === 'api_key') {
      if (p.apiKeyIn === 'query') query[p.apiKeyName] = this.sec.apiKey;
      else headers[p.apiKeyName] = this.sec.apiKey;
    }
    return { headers, query };
  }

  // Opcoes de TLS do agente HTTPS (mTLS)
  tls() {
    if (!this.p.mtls) return null;
    return { cert: this.sec.mtlsCert, key: this.sec.mtlsKey, passphrase: this.sec.mtlsPassphrase || undefined };
  }

  // Identificacao sem segredos, gravada no teste
  info() {
    const p = this.p;
    const c = this.token && this.token.split('.').length === 3 ? decodeJwt(this.token) : {};
    const identity = c.appid || c.azp || p.clientId || p.username || (p.type === 'api_key' ? `${p.apiKeyName} (${p.apiKeyIn})` : null) || (p.type === 'bearer' ? 'token fixo' : null);
    return {
      profileId: p.id || null,
      profileName: p.name,
      type: p.type,
      typeLabel: AUTH_TYPES[p.type].label,
      mtls: !!p.mtls,
      clientId: p.clientId || null,
      username: p.username || null,
      appid: c.appid || null,
      azp: c.azp || null,
      aud: c.aud || null,
      roles: c.roles || [],
      tokenVersion: c.ver || null,
      identity,
      expiresAt: this.isToken && this.expiresAt ? new Date(this.expiresAt).toISOString() : null,
    };
  }

  // Descarta os segredos da memoria ao final do uso
  dispose() {
    this.sec = {};
    this.token = null;
  }
}

// Conjunto de credenciais de um teste: um provedor por perfil, mapeado para cada API.
export class AuthSet {
  constructor(byApi, providers) {
    this.byApi = byApi;       // api -> AuthProvider
    this.providers = providers; // provedores distintos
    this.sent = {};           // api -> assinatura do material ja enviado aos workers
  }

  // profiles: lista salva; selection: { api: profileId }; secrets: { profileId: { campo: valor } }; appOf: api -> aplicacao
  static build(apis, profiles, selection = {}, secrets = {}, appOf = () => null) {
    const byId = new Map(profiles.map((p) => [p.id, p]));
    const cache = new Map();
    const byApi = {};
    for (const a of apis) {
      const pid = selection[a];
      if (!pid) throw new Error(`Selecione a credencial da API ${a}.`);
      const p = byId.get(pid);
      if (!p) throw new Error(`Perfil de credencial da API ${a} não encontrado (pode ter sido excluído).`);
      if (!supports(p, a, appOf)) throw new Error(`O perfil "${p.name}" não suporta a API ${a}.`);
      if (!cache.has(pid)) cache.set(pid, new AuthProvider(p, secrets[pid] || {}));
      byApi[a] = cache.get(pid);
    }
    return new AuthSet(byApi, [...cache.values()]);
  }

  // Mesmo material para todas as APIs (ensaio e autoteste)
  static fixed(apis, headers, info) {
    const prov = {
      lastError: null, refreshCount: 0,
      get: async () => null, ensureFresh() {}, material: () => ({ headers: { ...headers }, query: {} }), tls: () => null,
      info: () => ({ ...info }), dispose() {},
    };
    return new AuthSet(Object.fromEntries(apis.map((a) => [a, prov])), [prov]);
  }

  async prepare() { await Promise.all(this.providers.map((p) => p.get())); }

  ensureFresh() { for (const p of this.providers) p.ensureFresh(); }

  material(api) {
    const pr = this.byApi[api];
    if (!pr) throw new Error(`Sem credencial para a API ${api}.`);
    const m = pr.material();
    this.sent[api] = JSON.stringify(m);
    return m;
  }

  tls(api) { return this.byApi[api]?.tls() || null; }

  // APIs cujo material mudou (token renovado) desde o ultimo envio aos workers
  changed() {
    const out = [];
    for (const api of Object.keys(this.byApi)) {
      const m = this.byApi[api].material();
      const sig = JSON.stringify(m);
      if (sig !== this.sent[api]) { this.sent[api] = sig; out.push([api, m]); }
    }
    return out;
  }

  get lastError() { return this.providers.map((p) => p.lastError).filter(Boolean).join(' | ') || null; }

  get refreshCount() { return this.providers.reduce((s, p) => s + (p.refreshCount || 0), 0); }

  covers(apis) { return apis.every((a) => this.byApi[a]); }

  info() { return Object.fromEntries(Object.entries(this.byApi).map(([a, p]) => [a, p.info()])); }

  // Compatibilidade com relatorios antigos: client app principal (primeiro com appid/azp ou identidade)
  clientInfo() {
    const all = Object.values(this.info());
    const x = all.find((i) => i.appid || i.azp) || all[0] || {};
    return { appid: x.appid || x.identity || null, azp: x.azp || null, aud: x.aud || null, roles: x.roles || [], tokenVersion: x.tokenVersion || null, expiresAt: x.expiresAt || null };
  }

  dispose() { for (const p of this.providers) p.dispose(); }
}
