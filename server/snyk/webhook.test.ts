/** Webhook Snyk : signature HMAC, evenements, doublons, regroupement. Aucun appel reseau. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { WebhookReceiver, debounce, sign, verifySignature } from './webhook.ts';

const SECRET = 'a8be22bb7bed43a3ac24de3580093560';
const body = (value: unknown) => Buffer.from(JSON.stringify(value));

describe('verifySignature', () => {
  const raw = body({ webhookId: 'abc' });

  it('accepte la signature HMAC-SHA256 du corps brut', () => {
    const expected = `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`;
    assert.equal(sign(raw, SECRET), expected);
    assert.equal(verifySignature(raw, expected, SECRET), true);
    assert.equal(verifySignature(raw, expected.toUpperCase().replace('SHA256=', 'sha256='), SECRET), true, 'hex insensible a la casse');
  });

  it('refuse un autre secret, un corps modifie, un format invalide', () => {
    const good = sign(raw, SECRET);
    assert.equal(verifySignature(raw, sign(raw, 'autre-secret'), SECRET), false);
    assert.equal(verifySignature(Buffer.concat([raw, Buffer.from(' ')]), good, SECRET), false, 'un octet de plus change tout');
    assert.equal(verifySignature(raw, good.replace('sha256=', ''), SECRET), false, 'prefixe obligatoire');
    assert.equal(verifySignature(raw, `sha1=${crypto.createHmac('sha1', SECRET).update(raw).digest('hex')}`, SECRET), false);
    assert.equal(verifySignature(raw, 'sha256=7d38cdd689735b008b3c702edd92eea23791c5f6', SECRET), false, 'longueur SHA-1 refusee');
    assert.equal(verifySignature(raw, undefined, SECRET), false);
    assert.equal(verifySignature(raw, good, ''), false, 'pas de secret : tout est refuse');
  });

  it('signe les octets recus, pas une re-serialisation', () => {
    // Meme objet, espaces differents : la signature du JSON re-serialise ne correspond pas.
    const pretty = Buffer.from('{ "webhookId" : "abc" }');
    assert.equal(verifySignature(pretty, sign(pretty, SECRET), SECRET), true);
    assert.equal(verifySignature(pretty, sign(JSON.stringify(JSON.parse(pretty.toString())), SECRET), SECRET), false);
  });
});

function receiver(tracked: string[] = ['p1']) {
  const collects: string[] = [];
  const r = new WebhookReceiver({ secret: SECRET, isTrackedProject: (id) => tracked.includes(id), requestCollect: (why) => collects.push(why) });
  const send = (event: string, payload: unknown, extra: Record<string, string> = {}) => {
    const raw = body(payload);
    return r.handle({ rawBody: raw, headers: { 'x-snyk-event': event, 'x-hub-signature': sign(raw, SECRET), ...extra } });
  };
  return { r, collects, send };
}

describe('WebhookReceiver', () => {
  it('ping : 200 sans collecte', () => {
    const { collects, send } = receiver();
    assert.equal(send('ping/v0', { webhookId: 'w1' }).status, 200);
    assert.deepEqual(collects, []);
  });

  it('project_snapshot d\'un projet suivi : 202 et collecte demandee', () => {
    const { collects, send } = receiver();
    const res = send('project_snapshot/v0', { project: { id: 'p1', name: 'Brand Sites/Web.App:site/package.json' }, newIssues: [], removedIssues: [] });
    assert.equal(res.status, 202);
    assert.deepEqual(collects, ['snapshot Brand Sites/Web.App:site/package.json']);
  });

  it('projet pas encore collecte mais d\'un repo suivi (par son nom) : collecte demandee', () => {
    const collects: string[] = [];
    const r = new WebhookReceiver({
      secret: SECRET,
      isTrackedProject: (id, name) => id === 'p1' || (name ?? '').startsWith('Brand Sites/Web.App'),
      requestCollect: (why) => collects.push(why),
    });
    const raw = body({ project: { id: 'nouveau', name: 'Brand Sites/Web.App:api/package.json' } });
    assert.equal(r.handle({ rawBody: raw, headers: { 'x-snyk-event': 'project_snapshot/v0', 'x-hub-signature': sign(raw, SECRET) } }).status, 202);
    assert.equal(collects.length, 1);
  });

  it('projet non suivi : 202 ignore', () => {
    const { collects, send } = receiver();
    assert.equal(send('project_snapshot/v0', { project: { id: 'autre' } }).status, 202);
    assert.deepEqual(collects, []);
  });

  it('signature absente ou fausse : 401, rien n\'est traite', () => {
    const { r, collects } = receiver();
    const raw = body({ project: { id: 'p1' } });
    assert.equal(r.handle({ rawBody: raw, headers: { 'x-snyk-event': 'project_snapshot/v0' } }).status, 401);
    assert.equal(r.handle({ rawBody: raw, headers: { 'x-snyk-event': 'project_snapshot/v0', 'x-hub-signature': sign(raw, 'faux') } }).status, 401);
    assert.deepEqual(collects, []);
  });

  it('meme X-Snyk-Transport-ID : traite une seule fois', () => {
    const { collects, send } = receiver();
    const headers = { 'x-snyk-transport-id': 't-1' };
    send('project_snapshot/v0', { project: { id: 'p1' } }, headers);
    const again = send('project_snapshot/v0', { project: { id: 'p1' } }, headers);
    assert.equal(again.body.duplicate, true);
    assert.equal(collects.length, 1);
  });

  it('version inconnue ou corps invalide', () => {
    const { r, send } = receiver();
    assert.equal(send('project_snapshot/v1', { project: { id: 'p1' } }).status, 202);
    assert.equal(send('project_snapshot/v0', { nope: true }).status, 400);
    const raw = Buffer.from('pas du json');
    assert.equal(r.handle({ rawBody: raw, headers: { 'x-snyk-event': 'ping/v0', 'x-hub-signature': sign(raw, SECRET) } }).status, 400);
    assert.equal(r.handle({ rawBody: undefined, headers: {} }).status, 400);
  });
});

describe('debounce', () => {
  it('regroupe les demandes en une execution', async () => {
    const batches: string[][] = [];
    const fire = debounce((reasons) => batches.push(reasons), 20);
    fire('a');
    fire('b');
    const keepAlive = setTimeout(() => {}, 200);
    await new Promise((r) => setTimeout(r, 60));
    clearTimeout(keepAlive);
    fire('c');
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(batches, [['a', 'b'], ['c']]);
  });
});
