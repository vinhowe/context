---
name: bump-t3
description: Bump the read-only `vendor/t3code` submodule and lockstepped `t3` server package, align `effect`, and run the real-binary T3 contract smoke test.
---

# Bump Upstream T3 Code (`vendor/t3code`)

`vendor/t3code` is a read-only upstream submodule. Never edit files inside `vendor/t3code` directly; reconcile adapter changes in `packages/agents/src/lib/` instead (`invariant/t3-version-sync` enforces lockstep between `apps/sidebar/package.json`, `packages/agents/t3-release.json`, `vendor/t3code`, and `pnpm-workspace.yaml`'s `effect` pin).

## 1. Dry-Run & Bump

```bash
# Preview the target version, Effect alignment, and workspace edits
pnpm bump:t3 --latest --dry-run

# Perform the bump to latest published `t3` (or an explicit version like 0.1.14)
pnpm bump:t3 --latest
```

`scripts/bump-t3.ts` moves `vendor/t3code` to the released tag, updates `apps/sidebar/package.json`, `packages/agents/t3-release.json`, and `pnpm-workspace.yaml`, detaches stale worktree symlinks, and installs both workspaces.

## 2. Reconcile Adapter & Verify

1. Inspect breaking contract or runtime changes and update `packages/agents/src/lib/t3.ts` and `packages/agents/src/lib/machines.ts` (UI components must never import `@t3tools/*` directly).
2. Run the full repo check and real-binary T3 contract smoke test:

```bash
pnpm check
pnpm smoke:t3
```

3. Keep the submodule bump + lockstep manifest changes in their own clean commit before follow-up feature work.
