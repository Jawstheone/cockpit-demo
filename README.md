# Cockpit

*[Version française](README.fr.md)*

**A single page to run a fleet of websites: deploy, configure, monitor, test and secure.**

When I join a client, information is often everywhere, scattered across different tools. I like to gather what I need day to day into a single tool, when possible. Cockpit is an example of what I built for a client: the control panel for a fleet of 7 brand websites hosted on Azure.

> **This repository is a public demo.** Brands, sites, pipelines and vulnerabilities are fictional, and every integration (Azure DevOps, Azure, Snyk, Teams) is simulated. The demo server refuses any outgoing network call.

**Live demo:** <https://cockpit-demo.yakafaucon.fr>

![Cockpit home page](docs/screenshots/home.jpg)

## What it does

| Tab | What you get | Safeguard |
|---|---|---|
| **Release** | Pick a version, deploy it to pre-production on all 7 brands in parallel, follow each deployment live, then open the sites in private windows. | Never approves the production swap: that stays a human action in Azure. |
| **Configuration** | A matrix of every setting across 7 brands × 4 environments (Azure DevOps variable groups). Edit, add, copy or delete, through a change plan you confirm. | Backup before every write, audit log, writes limited to the sites' own libraries. |
| **Health Check** | Every site on 6 environments at a glance, redirects and "migrated" sites, server CPU/RAM, logs, restart with tracking. | Production can't be restarted from the tool. |
| **TNR** | Latest Playwright regression run per environment: failures, screenshots, logs, re-run. | Confirmation required, never two runs at once on the same pipeline. |
| **Snyk** | Vulnerabilities across 3 teams, 90-day trend, what to fix first, local "accepted risk" masks, Teams alerts. | Read-only Snyk account; masks only live in Cockpit. |

### Claude Code prompts

For a failed test or a vulnerable repo, Cockpit writes a prompt ready to paste into [Claude Code](https://code.claude.com/docs/en/overview): the full context (error, stack trace, screenshots, logs, or the list of issues with fixed versions), plus a method: diagnose and propose a plan before touching anything, then one commit per fix. This is where the tool saves the most time.

| Snyk | TNR |
|---|---|
| ![Snyk tab](docs/screenshots/snyk.jpg) | ![TNR failures](docs/screenshots/tnr.jpg) |
| **Health Check** | **Configuration** |
| ![Health Check tab](docs/screenshots/health.jpg) | ![Configuration tab](docs/screenshots/config.jpg) |

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React + Vite] -->|/api, SSE| S[Cockpit server<br/>Node.js + Express]
  S --> ADO[Azure DevOps<br/>releases, libraries, pipelines, tests]
  S --> AZ[Azure<br/>web apps, logs, metrics]
  S --> SN[Snyk REST API<br/>read-only]
  S --> T[Teams<br/>alerts]
  S --- DB[(SQLite<br/>Snyk history)]
```

- The browser only talks to the Cockpit server. Tokens stay on the server and never reach the browser.
- Each screen is read back from the source (Azure, Snyk), not rebuilt from what was clicked. Only the Snyk history is stored locally, to draw trends.
- Deployments are followed live through Server-Sent Events.

## Technical choices

- **Few dependencies.** At runtime: `express` and `express-rate-limit`, nothing else. SQLite is Node's built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html). Tests use the built-in `node --test` runner. The server runs TypeScript directly through Node's type stripping, with no build step.
- **Safeguards in code, not in good intentions.** Guards against production approvals and against writes outside the sites' libraries, URL allow-lists, error messages that never leak internals, rate limiting.
- **A locked demo mode** (`DEMO=1`), enforced on the server:
  - mock data is forced and sensitive environment variables are wiped;
  - `fetch`, `http(s)`, `child_process` and disk writes are blocked;
  - a test walks the whole API and fails on the slightest outgoing call.
- **One state per visitor** in the demo (`AsyncLocalStorage` and a session cookie): your changes are only visible to you, and "Reset my demo" starts over.
- **Realistic demo data.** The Snyk history is built by replaying 90 daily collections through the real collection code. The TNR screenshots are mock-ups of a fictional site, drawn pixel by pixel with no image dependency.
- **Bilingual UI** (FR/EN) with no i18n library: a 50-line module.

## Run it locally

Requires Node ≥ 22.18.

```bash
npm ci
npm run build && npm run start:demo   # http://localhost:5174, locked demo mode
```

For development (Vite with hot reload, simulated data):

```bash
npm run dev:mock    # http://localhost:5173
```

With Docker (the image always runs in demo mode):

```bash
docker compose up -d --build   # http://127.0.0.1:5174
```

To host it behind HTTPS, see [docs/DEPLOY.md](docs/DEPLOY.md) (in French).

Other commands:

```bash
npm test            # server tests (node --test)
npm run typecheck   # client + server
npm run build       # typecheck + Vite build -> dist/
```

## License

[MIT](LICENSE)
