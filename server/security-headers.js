/**
 * En-tetes de securite sur toutes les reponses (API et front), sans dependance (pas de helmet).
 *
 * Le front build par Vite ne charge que des fichiers de la meme origine : aucun script ni style en
 * ligne, aucune ressource externe. La CSP peut donc tout restreindre a 'self'. Les styles poses par
 * React passent par le CSSOM (element.style), que style-src 'self' n'interdit pas.
 * HSTS reste au reverse proxy, qui seul sait si le site est servi en HTTPS.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const HEADERS = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

/** Middleware Express : pose les en-tetes ; une route peut ensuite les remplacer (captures TNR). */
export function securityHeaders() {
  return (req, res, next) => {
    res.set(HEADERS);
    next();
  };
}

/**
 * Cache des fichiers du build : les fichiers de dist/assets ont un hash dans leur nom, on les garde
 * un an ; index.html est toujours revalide, pour qu'une nouvelle version soit vue tout de suite.
 */
export function staticCacheHeaders(res, filePath) {
  if (/[\\/]assets[\\/]/.test(filePath)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
  else if (filePath.endsWith('.html')) res.set('Cache-Control', 'no-cache');
}
