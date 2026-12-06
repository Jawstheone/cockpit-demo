/** Garde-fou des URL (SSRF de /api/ping, injection d'options dans /api/open-private). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allowedHosts, checkUrl, checkUrls } from './url-guard.js';

const cfg = {
  azure: { org: 'demo-org' },
  brands: [
    { url: 'https://app-demo-prd-01-preprod.azurewebsites.net', prodUrl: 'https://www.brand1.example.com' },
    { url: 'pas une url', prodUrl: null },
  ],
};

describe('url-guard', () => {
  const hosts = allowedHosts(cfg);

  it('autorise les sites des brands et Azure DevOps de l\'org', () => {
    assert.deepEqual([...hosts].sort(), ['app-demo-prd-01-preprod.azurewebsites.net', 'demo-org.visualstudio.com', 'dev.azure.com', 'www.brand1.example.com']);
    assert.deepEqual(checkUrl('https://www.brand1.example.com/fr-fr/', hosts), { ok: true, url: 'https://www.brand1.example.com/fr-fr/' });
    assert.equal(checkUrl('https://dev.azure.com/demo-org/Brand%20Sites/_releaseProgress?releaseId=1', hosts).ok, true);
    assert.equal(checkUrl('https://WWW.BRAND1.EXAMPLE.COM/', hosts).ok, true);
  });

  it('refuse le reseau interne et les hotes inconnus (SSRF)', () => {
    for (const raw of ['http://169.254.169.254/metadata/instance', 'http://localhost:5174/api/status', 'https://evil.example.com', 'https://www.brand1.example.com.evil.com/']) {
      assert.equal(checkUrl(raw, hosts).ok, false, raw);
    }
  });

  it('refuse les options de navigateur et les protocoles exotiques', () => {
    for (const raw of ['--renderer-cmd-prefix=/bin/sh', '--utility-cmd-prefix=calc', 'file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings']) {
      assert.equal(checkUrl(raw, hosts).ok, false, raw);
    }
  });

  it('refuse identifiants, vide, trop long', () => {
    assert.equal(checkUrl('https://user:pass@www.brand1.example.com/', hosts).ok, false);
    assert.equal(checkUrl('', hosts).ok, false);
    assert.equal(checkUrl(undefined, hosts).ok, false);
    assert.equal(checkUrl(`https://www.brand1.example.com/${'a'.repeat(3000)}`, hosts).ok, false);
  });

  it('filtre une liste et donne les motifs de refus', () => {
    const r = checkUrls(['https://www.brand1.example.com/', '--incognito', 'http://10.0.0.1/'], hosts);
    assert.deepEqual(r.urls, ['https://www.brand1.example.com/']);
    assert.equal(r.rejected.length, 2);
  });
});
