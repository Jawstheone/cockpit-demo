import { config } from './config.js';

/** Un seul GET, avec timeout. Retourne { ok, status, error, durationMs }. */
export async function pingOnce(url, { requestTimeoutMs, expectStatus, headers } = {}) {
  // En mock, aucune requete : les URL des brands sont fictives (*.example.com).
  if (config.mock) return mockPing(url);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    requestTimeoutMs ?? config.healthCheck.requestTimeoutMs,
  );
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: headers ?? { 'User-Agent': 'cockpit/1.0 (health-check)' },
    });
    const accepted = expectStatus ?? config.healthCheck.expectStatus;
    return {
      ok: accepted.includes(res.status),
      status: res.status,
      finalUrl: res.url,
      durationMs: Date.now() - started,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      durationMs: Date.now() - started,
      error: error.name === 'AbortError' ? 'timeout' : error.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Reponse simulee : 200 apres un court delai. */
function mockPing(url) {
  const durationMs = 80 + Math.round(Math.random() * 320);
  return new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 200, finalUrl: url, durationMs, error: null }), durationMs));
}

export function healthUrl(brandUrl) {
  if (!brandUrl) return null;
  const path = config.healthCheck.path ?? '/';
  try {
    return new URL(path, brandUrl).toString();
  } catch {
    return brandUrl;
  }
}

/**
 * Ping jusqu'a obtenir un statut attendu, ou expiration.
 * onAttempt({ attempt, result }) permet de pousser l'info en live.
 */
export async function waitUntilUp(url, { signal, onAttempt } = {}) {
  const { timeoutMs, intervalMs } = config.healthCheck;
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  // En mock on ne va evidemment pas joindre des URLs bidon.
  if (config.mock) {
    await sleep(2500);
    return { ok: true, status: 200, attempts: 1, mock: true };
  }

  while (Date.now() < deadline) {
    if (signal?.aborted) return { ok: false, aborted: true, attempts: attempt };
    attempt += 1;
    const result = await pingOnce(url);
    onAttempt?.({ attempt, result });
    if (result.ok) return { ...result, attempts: attempt };
    await sleep(intervalMs);
  }
  return { ok: false, status: null, error: 'timeout', attempts: attempt };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
