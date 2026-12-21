// Utilitario de leitura de JWT (claims appid/azp/roles), usado pelos perfis de autenticacao (lib/auth.js).

export function decodeJwt(token) {
  try {
    const payload = token.split('.')[1];
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}
