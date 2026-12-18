## Summary

<!-- Briefly describe what this pull request changes and why. -->

## Change Type

- [ ] Bug fix
- [ ] Feature / template enhancement
- [ ] Security hardening
- [ ] Documentation / Agent Skill update
- [ ] CI / packaging

## Verification Checklist

- [ ] `vp check` passes cleanly
- [ ] `pnpm build` passes cleanly
- [ ] `pnpm test` passes cleanly
- [ ] `pnpm test:matrix` passes (`--full` run if dependencies, scripts, imports, or builds changed)
- [ ] `node scripts/sync-skills.mjs --check` passes (if `skills/` or references changed)
- [ ] `pnpm --filter create-web-starter run stage:npm` & `npm pack --dry-run packages/cli/.npm-publish` verified (if CLI or templates changed)
- [ ] Documentation / README / skill references updated if flags or generated commands changed
