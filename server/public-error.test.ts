/** Messages d'erreur renvoyes au navigateur : detail en local, reference en production (5xx). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { publicError } from './public-error.js';

const prod = { NODE_ENV: 'production' };
const logs: string[] = [];
const logger = { error: (m: string) => logs.push(m) };

describe('publicError', () => {
  it('en local : message complet', () => {
    assert.deepEqual(publicError(new Error('Azure 500 : detail interne'), 502, {}, { env: {}, logger }), { error: 'Azure 500 : detail interne' });
  });

  it('en production : 5xx remplace par une reference, detail dans les logs', () => {
    const body = publicError(new Error('Azure 500 : detail interne'), 502, { steps: ['a'] }, { env: prod, logger });
    assert.match(body.error, /^Erreur côté serveur \(réf\. [0-9a-f]{8}\)/);
    assert.ok(!body.error.includes('detail interne'));
    assert.equal('steps' in body, false, 'pas de details supplementaires sur une erreur masquee');
    assert.ok(logs.some((l) => l.includes(body.ref as string) && l.includes('detail interne')));
  });

  it('en production : 4xx et erreurs marquees expose restent lisibles', () => {
    assert.deepEqual(publicError(new Error('version manquante'), 400, { code: 'X' }, { env: prod, logger }), { error: 'version manquante', code: 'X' });
    const exposed = Object.assign(new Error('Token Snyk refuse : expire'), { expose: true });
    assert.equal(publicError(exposed, 502, { kind: 'auth' }, { env: prod, logger }).error, 'Token Snyk refuse : expire');
  });
});
