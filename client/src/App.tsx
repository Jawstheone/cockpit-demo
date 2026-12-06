import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, subscribeRun } from './api';
import type { BrandRow, Catalog, DerivedState, HealthResult, Run, ServerStatus } from './types';
import { VersionPicker } from './components/VersionPicker';
import { BrandTable } from './components/BrandTable';
import { TestPanel } from './components/TestPanel';
import { SwapPanel } from './components/SwapPanel';
import { ConfigPage } from './config/ConfigPage';
import { HomePage } from './home/HomePage';
import { HealthPage } from './health/HealthPage';
import { SnykPage } from './snyk/SnykPage';
import { TnrPage } from './tnr/TnrPage';

type Tab = 'home' | 'release' | 'config' | 'health' | 'tnr' | 'snyk';
const TABS: Tab[] = ['release', 'config', 'health', 'tnr', 'snyk'];
// "#snyk?org=front&repo=..." : l'onglet peut porter ses filtres apres "?" (lien partageable).
// "/#" (ou une adresse inconnue) : page d'accueil.
const tabFromHash = (): Tab => TABS.find((t) => window.location.hash.split('?')[0] === `#${t}`) ?? 'home';

export default function App() {
  const [tab, setTabState] = useState<Tab>(tabFromHash);
  const setTab = (next: Tab) => {
    window.location.hash = next === 'home' ? '' : next;
    setTabState(next);
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    const onHash = () => setTabState(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [health, setHealth] = useState<Record<string, HealthResult>>({});
  const [prodHealth, setProdHealth] = useState<Record<string, HealthResult>>({});
  const [checking, setChecking] = useState(false);
  const [checkingProd, setCheckingProd] = useState(false);
  const [swapNotice, setSwapNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadCatalog = useCallback(async (refresh = false) => {
    refresh ? setRefreshing(true) : setLoading(true);
    try {
      const data = await api.catalog(refresh);
      setCatalog(data);
      setVersion((current) =>
        current && data.versions.some((v) => v.version === current) ? current : data.defaultVersion,
      );
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    api.status().then(setStatus).catch(() => undefined);
    loadCatalog();
    return subscribeRun((next) => {
      if (!('brands' in next)) return setRun(null);
      setRun(next);
      if (next.state === 'running') setVersion(next.version);
    });
  }, [loadCatalog]);

  useEffect(() => {
    if (run?.state === 'finished') loadCatalog(true);
  }, [run?.state, run?.id, loadCatalog]);

  const selected = useMemo(
    () => catalog?.versions.find((v) => v.version === version) ?? null,
    [catalog, version],
  );

  /**
   * Version de reference du tableau.
   *
   * Normalement c'est la version selectionnee. Mais juste apres un swap, la
   * version qui vient de partir en prod sort de la liste des livrables (elle
   * EST la prod) : il n'y a plus rien a selectionner. Sans repli, la page se
   * viderait a chaque MEP — precisement au moment ou on veut valider la prod.
   * On retombe donc sur la version en production.
   */
  const reference = selected?.version ?? catalog?.prod.version ?? null;

  /**
   * La ligne de chaque brand vient d'Azure (version reellement en pre-prod),
   * pas de ce que cette session a fait. Une livraison en cours ne fait que
   * l'enrichir. Sans ca, recharger la page donne l'impression que rien n'a
   * jamais ete livre.
   */
  const rows = useMemo<BrandRow[]>(() => {
    if (!catalog) return [];
    const runByKey = new Map((run?.brands ?? []).map((b) => [b.key, b]));

    return catalog.brands.map((brand) => {
      const candidate = selected?.byBrand[brand.key] ?? null;
      const target = selected ? (candidate?.version ?? null) : reference;

      let derived: DerivedState;
      if (brand.error) derived = 'error';
      else if (!target) derived = 'absent';
      else if (brand.preprodVersion === target) derived = 'up-to-date';
      else if (selected && !candidate) derived = 'absent';
      else derived = 'to-deploy';

      return {
        brand,
        candidate,
        target,
        derived,
        swapped: !!target && brand.prodVersion === target,
        run: runByKey.get(brand.key) ?? null,
        health: health[brand.key] ?? null,
        prodHealth: prodHealth[brand.key] ?? null,
      };
    });
  }, [catalog, selected, reference, run, health, prodHealth]);

  const running = run?.state === 'running';
  const toDeploy = rows.filter((r) => r.derived === 'to-deploy').length;
  const upToDate = rows.filter((r) => r.derived === 'up-to-date').length;
  const allDelivered = !!selected && toDeploy === 0 && upToDate > 0;

  const deploy = async () => {
    if (!version) return;
    setError(null);
    setHealth({});
    try {
      setRun(await api.deploy(version));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const open = async (
    urls: string[],
    mode: 'incognito' | 'normal',
    setMessage: (m: string | null) => void,
  ) => {
    setMessage(null);
    if (!urls.length) return setMessage('Aucune URL à ouvrir.');
    try {
      const result = await api.openPrivate(urls, mode);
      setMessage(
        result.ok
          ? `${urls.length} onglet(s) ouverts dans ${result.browser}${
              mode === 'normal' ? ' (session normale)' : ' (navigation privée)'
            }.`
          : (result.reason ?? 'Ouverture impossible.'),
      );
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  const openAll = (urls: string[]) => open(urls, 'incognito', setNotice);
  const openOne = (url: string) => openAll([url]);
  const openSwapPages = (urls: string[]) => open(urls, 'normal', setSwapNotice);
  const openProd = (urls: string[]) => open(urls, 'incognito', setSwapNotice);

  const checkProd = async () => {
    setCheckingProd(true);
    setSwapNotice(null);
    try {
      const { results } = await api.pingAll('prod');
      setProdHealth(Object.fromEntries(results.map((r) => [r.key, r])));
      const ko = results.filter((r) => !r.ok).length;
      setSwapNotice(
        ko === 0
          ? `Les ${results.length} sites de production répondent.`
          : `${ko} site(s) de production ne répondent pas — détail sur chaque ligne.`,
      );
    } catch (err) {
      setSwapNotice((err as Error).message);
    } finally {
      setCheckingProd(false);
    }
  };

  const checkAll = async () => {
    setChecking(true);
    setNotice(null);
    try {
      const { results } = await api.pingAll();
      setHealth(Object.fromEntries(results.map((r) => [r.key, r])));
      const ko = results.filter((r) => !r.ok).length;
      setNotice(
        ko === 0
          ? `Les ${results.length} sites répondent.`
          : `${ko} site(s) ne répondent pas — détail sur chaque ligne.`,
      );
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const blockingIssues = status?.issues.filter((i) => i.level === 'error') ?? [];

  return (
    <div className="app">
      {status?.demo && (
        <p className="demo-strip" role="note">
          <strong>Démo</strong> : données fictives, aucune action réelle. Vos actions ne sont visibles que par vous.{' '}
          <button
            type="button"
            className="demo-strip__reset"
            onClick={() => {
              api
                .demoReset()
                .catch(() => undefined)
                .finally(() => window.location.reload());
            }}
          >
            Réinitialiser ma démo
          </button>
        </p>
      )}
      <header className="topbar">
        <div className="topbar__title">
          <h1 className="topbar__logo">
            {/* Le logo ramene a l'accueil ("/#"). */}
            <a
              href="#"
              title="Accueil"
              aria-current={tab === 'home' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                setTab('home');
              }}
            >
              {/* Theme sombre par defaut : texte du logo en clair ; theme clair : logo d'origine. */}
              <picture>
                <source srcSet="/cockpit-logo.png" media="(prefers-color-scheme: light)" />
                <img src="/cockpit-logo-dark.png" alt="Cockpit, accueil" width={123} height={40} />
              </picture>
            </a>
          </h1>
          <span className="muted small">
            {!status ? '…' : status.demo ? null : `${status.org} / ${status.project}`}
            {status?.mock && <span className="tag tag--mock">{status.demo ? 'DÉMO' : 'MOCK'}</span>}
          </span>
        </div>
        <nav className="tabs" aria-label="Sections">
          <button type="button" className={`tabs__item ${tab === 'release' ? 'is-on' : ''}`} onClick={() => setTab('release')}>
            Release
          </button>
          <button type="button" className={`tabs__item ${tab === 'config' ? 'is-on' : ''}`} onClick={() => setTab('config')}>
            Configuration
          </button>
          <button type="button" className={`tabs__item ${tab === 'health' ? 'is-on' : ''}`} onClick={() => setTab('health')}>
            Health Check
          </button>
          <button type="button" className={`tabs__item ${tab === 'tnr' ? 'is-on' : ''}`} onClick={() => setTab('tnr')}>
            TNR
          </button>
          <button type="button" className={`tabs__item ${tab === 'snyk' ? 'is-on' : ''}`} onClick={() => setTab('snyk')}>
            Snyk
          </button>
        </nav>
        <div className="topbar__actions">
          {tab === 'release' && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => loadCatalog(true)}
              disabled={refreshing || running}
            >
              {refreshing ? 'Actualisation…' : 'Actualiser'}
            </button>
          )}
        </div>
      </header>

      {tab === 'home' ? (
        <HomePage onOpen={setTab} />
      ) : tab === 'config' ? (
        <ConfigPage />
      ) : tab === 'health' ? (
        <HealthPage />
      ) : tab === 'tnr' ? (
        <TnrPage />
      ) : tab === 'snyk' ? (
        <SnykPage />
      ) : (
      <>
      <main className="main">
        {blockingIssues.map((issue) => (
          <div key={issue.message} className="banner banner--error">
            {issue.message}
          </div>
        ))}
        {status?.issues
          .filter((i) => i.level === 'warn')
          .map((issue) => (
            <div key={issue.message} className="banner banner--warn">
              {issue.message}
            </div>
          ))}
        {catalog?.warnings.map((warning) => (
          <div key={warning} className="banner banner--warn">
            {warning}
          </div>
        ))}
        {error && <div className="banner banner--error">{error}</div>}

        {run?.restored && (
          <div className={`banner ${run.interrupted ? 'banner--warn' : 'banner--info'}`}>
            <strong>
              Livraison du{' '}
              {new Date(run.startedAt).toLocaleString('fr-FR', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              en {run.version}, restaurée
            </strong>
            <span>
              {run.interrupted
                ? 'Le serveur a été arrêté pendant le suivi : les statuts non terminés sont marqués en échec, mais les déploiements Azure ont continué. Vérifie sur Azure avant de conclure.'
                : 'Résultat de la session précédente.'}
            </span>
          </div>
        )}

        {run?.approvalWarning && (
          <div className="banner banner--approval">
            <strong>Approbation prod en attente ×{run.approvalWarning.count}</strong>
            <span>{run.approvalWarning.message}</span>
          </div>
        )}

        <section className="card">
          <header className="card__head">
            <h2>Version à livrer en pré-prod</h2>
            {catalog && (
              <span className="muted small">
                {catalog.prod.version ? (
                  <>
                    en prod : <strong className="mono">{catalog.prod.version}</strong>
                    <span className="prod-note"> (non livrable)</span>
                  </>
                ) : catalog.prod.versions.length > 1 ? (
                  <span className="ko">prod hétérogène : {catalog.prod.versions.join(', ')}</span>
                ) : null}
                {' · maj '}
                {new Date(catalog.generatedAt).toLocaleTimeString('fr-FR')}
              </span>
            )}
          </header>

          {loading && <p className="empty">Lecture des releases Azure DevOps…</p>}
          {catalog && (
            <VersionPicker
              catalog={catalog}
              value={version}
              onChange={setVersion}
              disabled={running}
              prodStageName={status?.stages.prod}
            />
          )}

          {catalog && selected && !running && (
            <p className={`verdict ${allDelivered ? 'verdict--ok' : 'verdict--todo'}`}>
              {allDelivered ? (
                <>
                  <span className="verdict__badge">Déjà livré</span>
                  Les {upToDate} brands sont en <span className="mono">{selected.version}</span> en
                  pré-prod. Rien à faire — les sites sont prêts à être testés.
                </>
              ) : (
                <>
                  <span className="verdict__badge">À livrer</span>
                  {toDeploy} brand{toDeploy > 1 ? 's' : ''} sur {rows.length} {toDeploy > 1 ? 'ne sont' : "n'est"}{' '}
                  pas encore en <span className="mono">{selected.version}</span>.
                  {upToDate > 0 && ` ${upToDate} déjà à jour.`}
                </>
              )}
            </p>
          )}
        </section>

        {catalog && (
          <section className="card">
            <header className="card__head">
              <h2>Brands</h2>
              <span className="muted small">
                stage pré-prod : <code>{status?.stages.preprod}</code>
              </span>
            </header>
            <BrandTable rows={rows} onOpenOne={openOne} />
          </section>
        )}

        {catalog && (
          <TestPanel
            rows={rows}
            version={reference}
            browserOk={(status?.browser.exists || status?.demo) ?? false}
            checking={checking}
            onOpenAll={openAll}
            onOpenOne={openOne}
            onCheckAll={checkAll}
            notice={notice}
          />
        )}

        {catalog && (
          <SwapPanel
            rows={rows}
            version={reference}
            prodVersion={catalog.prod.version}
            checking={checkingProd}
            onOpenNormal={openSwapPages}
            onOpenPrivate={openProd}
            onCheckProd={checkProd}
            notice={swapNotice}
          />
        )}
      </main>

      <footer className="actionbar">
        <div className="actionbar__info">
          {selected ? (
            <>
              <span className="mono strong">{selected.version}</span>
              <span className="muted">
                {allDelivered
                  ? `déjà en pré-prod sur ${upToDate} brands`
                  : `${toDeploy} brand${toDeploy > 1 ? 's' : ''} à livrer`}
                {selected.missingIn.length > 0 && ` · ${selected.missingIn.length} sans cette version`}
              </span>
            </>
          ) : (
            <span className="muted">Aucune version sélectionnée</span>
          )}
          {run && run.state !== 'idle' && <RunSummary run={run} />}
        </div>

        <div className="actionbar__buttons">
          {running && (
            <button type="button" className="btn btn--ghost" onClick={() => api.abort()}>
              Arrêter le suivi
            </button>
          )}
          <button
            type="button"
            className={`btn btn--lg ${allDelivered ? '' : 'btn--primary'}`}
            onClick={deploy}
            disabled={!selected || running || blockingIssues.length > 0}
            title={
              allDelivered
                ? 'Tout est déjà en pré-prod dans cette version — relancer forcera un redéploiement'
                : undefined
            }
          >
            {running
              ? 'Livraison en cours…'
              : allDelivered
                ? 'Re-livrer quand même'
                : `Livrer la pré-prod${toDeploy ? ` (${toDeploy})` : ''}`}
          </button>
        </div>
      </footer>
      </>
      )}
    </div>
  );
}

function RunSummary({ run }: { run: Run }) {
  const up = run.brands.filter((b) => b.status === 'up').length;
  const failed = run.brands.filter((b) => b.status === 'failed').length;
  const total = run.brands.filter((b) => b.status !== 'skipped').length;
  const tone = run.state === 'running' ? 'busy' : failed ? 'ko' : 'ok';
  return (
    <span className={`runsum runsum--${tone}`}>
      {run.state === 'running' ? 'En cours' : 'Terminé'} · {up}/{total} UP
      {failed > 0 && ` · ${failed} en échec`}
    </span>
  );
}
