# Public Launch Checklist — `create-web-starter`

> Positioning: **"Generate your SaaS foundation. Build your product on top of it."**
>
> Checkboxes below mark items **[x]** when repository files/verification already exist in this repo, and **[ ]** for manual GitHub/npm UI settings, recordings, publishing, or community outreach steps that must be executed by the maintainer.

---

## Phase A — Product Readiness

- **Repository files & local checks (Done):**
  - [x] GitHub landing page [README.md](../README.md) with positioning, quick start, verified config matrix, architecture layouts, accurate security overview, CLI reference, and AI integration guide.
  - [x] User-focused npm guide [packages/cli/README.md](../packages/cli/README.md) with Table of Contents, Monorepo vs Separate setup walkthroughs, and troubleshooting (`P1000`, `P1001`, `P2021`, port conflicts, Redis `503`).
  - [x] npm package metadata (`keywords`, `description`, `author`, `repository`, `homepage`, `bugs`) and [MIT LICENSE](../packages/cli/LICENSE).
  - [x] CLI `--dry-run`, non-interactive `--install`, and interactive prompt demonstrations captured from real runs (`v0.1.2` / `v0.1.3` source).
  - [x] Isolated npm tarball staging (`pnpm --filter create-web-starter run stage:npm`) and `npm pack --dry-run` verified free of `catalog:`/`workspace:` specs.
- **Maintainer / Pre-Tag Actions (Manual):**
  - [ ] Add a clean architecture diagram (Mermaid or SVG) to `README.md` or `docs/` if desired for visual scanning.
  - [ ] Draft concise changelog / release notes summarizing `0.2.0` (modular AI service foundation, Google/GitHub OAuth, security hardening, `pnpm@11.29.1` CI stability, documentation updates, and Agent Skill support).
  - [ ] Install & verify `create-web-starter@0.2.0` from an isolated packed `.tgz` (`npm install ./create-web-starter-0.2.0.tgz`) once built.

---

## Phase B — GitHub Repository Readiness

- **Completed in Repository Files (Done):**
  - [x] [CONTRIBUTING.md](../CONTRIBUTING.md)
  - [x] [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md)
  - [x] [SECURITY.md](../SECURITY.md)
  - [x] [AGENTS.md](../AGENTS.md)
  - [x] [.github/ISSUE_TEMPLATE/bug_report.yml](../.github/ISSUE_TEMPLATE/bug_report.yml), [feature_request.yml](../.github/ISSUE_TEMPLATE/feature_request.yml), and [config.yml](../.github/ISSUE_TEMPLATE/config.yml)
  - [x] [.github/PULL_REQUEST_TEMPLATE.md](../.github/PULL_REQUEST_TEMPLATE.md)
  - [x] Least-privilege `permissions` (`contents: read` at workflow level; `id-token: write` scoped strictly to OIDC `publish`) and SHA-pinned GitHub Actions in [ci.yml](../.github/workflows/ci.yml) and [release.yml](../.github/workflows/release.yml).
- **Manual GitHub UI Configuration (Maintainer Action Required):**
  - [ ] Confirm repository visibility is **Public** (`github.com/AjayKumar-DRB/create-web-starter`).
  - [ ] Set Repository **Description** (`Generate your SaaS foundation. Build your product on top of it. Modular Next.js, Express/NestJS, PostgreSQL/MongoDB & Redis starter CLI.`) and **Website** (`https://www.npmjs.com/package/create-web-starter`).
  - [ ] Add relevant **Topics**: `nextjs`, `nestjs`, `express`, `prisma`, `mongodb`, `redis`, `tailwindcss`, `saas-boilerplate`, `cli`, `typescript`, `monorepo`, `agent-skills`.
  - [ ] Upload a clean **Social Preview image** (`1280×640` PNG) under _Settings -> General -> Social preview_.
  - [ ] Configure **Branch protection / Rulesets** for `main`: require pull requests before merging and require CI checks (`generator-checks`, `matrix-full-ubuntu`, `docker-integration-linux`, `npm-pack-linux`, `cross-platform-smoke (windows-latest)`, etc.) to pass.
  - [ ] Protect **Release tags** matching `v*` (_Settings -> Rules -> Tags_) so only repository admins can create/delete release tags.
  - [ ] Enable **GitHub Discussions** (_Settings -> General -> Features -> Discussions_).
  - [ ] Enable **Secret scanning** and **Push protection** (_Settings -> Code security and analysis_).
  - [ ] Configure GitHub Environment **`npm-publish`** (_Settings -> Environments_) and link **npm Trusted Publishing** on `npmjs.com` for `.github/workflows/release.yml` (if using OIDC automated releases).

---

## Phase C — AI-Agent Readiness

- **Completed in Repository Files (Done):**
  - [x] Canonical Open Agent Skill [skills/create-web-starter/SKILL.md](../skills/create-web-starter/SKILL.md) (`name: create-web-starter`) with trigger/non-trigger rules, safety approval gates, adaptive 13-step workflow, and concise progressive references.
  - [x] Deterministic mirrors tracked in `.agents/skills/` (Codex / universal), `.claude/skills/` (Claude Code), and `.github/skills/` (GitHub Copilot), validated via `node scripts/sync-skills.mjs --check`.
  - [x] Repeatable agent prompt test suite documented in [agent-test-prompts.md](../skills/create-web-starter/references/agent-test-prompts.md).
  - [x] README AI-Agent Integration section updated with verified `skills` CLI commands.
  - [x] Verified `npx --yes skills@1.11.0 add . --list` and local isolated `-p --copy` installation.
- **Verified Installation Commands:**
  ```bash
  # Interactive project installation (from GitHub once pushed to main)
  npx skills add AjayKumar-DRB/create-web-starter --skill create-web-starter

  # Target Codex, Claude Code, and GitHub Copilot explicitly
  npx skills add AjayKumar-DRB/create-web-starter --skill create-web-starter --agent codex claude-code github-copilot
  ```
- **Manual Validation Remaining:**
  - [ ] Execute the 4 prompts in [agent-test-prompts.md](../skills/create-web-starter/references/agent-test-prompts.md) inside live **Codex**, **Claude Code**, and **GitHub Copilot** harnesses after pushing to GitHub, and record pass/fail notes.
  - [ ] Keep `skills/create-web-starter/` updated whenever CLI flags, stacks, or generated scripts change, always running `node scripts/sync-skills.mjs --sync` and `--check` before merging PRs.

---

## Phase D — Demonstration and Examples

- [ ] Record a focused 2–3 minute terminal walkthrough covering prompt selection -> `pnpm install` -> Docker `compose.mjs` -> `seed:admin` -> `pnpm dev` -> live `/login` and `/settings/appearance`.
- [ ] Capture one real **Monorepo** (`express + postgres + redis`) and one real **Separate** (`nestjs + both + mongo`) startup walkthrough/screenshot set.
- [ ] Record a short example showing an AI coding agent scaffolding `create-web-starter` cleanly and then implementing a small domain feature (e.g., an API endpoint + UI view) on top of the generated auth & DB layers.
- [ ] Add verified architecture diagram SVG/Mermaid graphic and genuine terminal GIF/screenshots (never fabricated metrics or mock UI captures) into [README.md](../README.md).

---

## Phase E — Public Distribution Channels

Publish tailored, high-signal technical writeups (never spam identical copy across subreddits or forums):

- **GitHub Releases:** Publish `v0.2.0` release notes highlighting supported stacks, `monorepo` vs `separate`, OAuth, optional AI foundation, security defaults, and AI-agent skill availability.
- **npm Package Page (`npmjs.com/package/create-web-starter`):** Sync updated `packages/cli/README.md` (`0.2.0`) so `npm create web-starter@latest` discovery shows complete docs cleanly.
- **Skills Directories (`skills.sh` / Agent Skill Indexes):** Verify `AjayKumar-DRB/create-web-starter` indexes cleanly via `npx skills find create-web-starter` after pushing `skills/create-web-starter/` to GitHub.
- **Dev.to & Hashnode:** Publish an engineering deep-dive: _"Why I Built a Zero-Rewrite SaaS Foundation Generator (Next.js 16, Express/NestJS, Dual Postgres/Mongo, Strict Session Auth)"_.
- **Hacker News (`Show HN`):** Concise architectural post focusing on real design tradeoffs (AST specifier rewriting instead of brittle regexes, single canonical templates across Monorepo + Separate, DB-authoritative sessions vs stale Redis caches, and Vite+ tooling).
- **Reddit (`r/nextjs`, `r/typescript`, `r/node`, `r/nestjs`):** Only share where rules allow `Show-off Saturday` / tool launches, tailored to each community with honest limitations.
- **Product Hunt:** Hold until the live demo recording, social preview image, and several external community bug-fixes are battle-tested cleanly.

---

## Phase F — Release and Maintenance

1. [ ] Merge changes to `main` and confirm **all GitHub Actions CI checks** pass cleanly across Linux, Windows, and macOS (`macos-15`).
2. [ ] Build, test, stage (`pnpm --filter create-web-starter run stage:npm`), and inspect tarball contents (`npm pack --dry-run packages/cli/.npm-publish`).
3. [ ] Verify `packages/cli/package.json` version (`0.2.0`) and metadata match the release tag (`v0.2.0`).
4. [ ] Publish manually from `packages/cli/.npm-publish` for initial releases (`npm publish packages/cli/.npm-publish --access public`) or trigger `.github/workflows/release.yml` via `v0.2.0` once `npm-publish` OIDC is verified.
5. [ ] Smoke-test published install from a clean temp folder:
   ```bash
   npx create-web-starter@latest smoke-check --dry-run
   ```
6. [ ] Publish GitHub Release notes linked to the tag.
7. [ ] Triage incoming GitHub Issues, Discussions, and Security Advisories regularly.
8. [ ] Monitor npm downloads, GitHub stars, bug reports, and external PRs while maintaining `skills/create-web-starter/` in lockstep with every CLI release.
