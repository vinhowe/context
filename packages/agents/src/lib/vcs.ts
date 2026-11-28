/**
 * Git refs and repository state from the T3 server, re-exported through `lib/t3.ts`.
 */
import { createVcsEnvironmentAtoms } from "@t3tools/client-runtime/state/vcs";
import type { EnvironmentId, VcsRef } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { read } from "./atoms.svelte";
import { runtime } from "./runtime";

const vcs = createVcsEnvironmentAtoms(runtime);
const BRANCH_LIST_LIMIT = 100;

export interface RepoRefs {
  readonly status: "loading" | "ready" | "failed";
  readonly isRepo: boolean;
  readonly hasPrimaryRemote: boolean;
  readonly refs: readonly VcsRef[];
}

const EMPTY_REFS: RepoRefs = { status: "loading", isRepo: false, hasPrimaryRemote: false, refs: [] };

/** Lists the repository's branches for a project folder. Reactive. */
export function repoRefs(id: EnvironmentId, cwd: string): RepoRefs {
  const result = read(vcs.listRefs({ environmentId: id, input: { cwd, limit: BRANCH_LIST_LIMIT } }));
  if (AsyncResult.isSuccess(result)) {
    return {
      status: "ready",
      isRepo: result.value.isRepo,
      hasPrimaryRemote: result.value.hasPrimaryRemote,
      refs: result.value.refs,
    };
  }
  return AsyncResult.isFailure(result) ? { ...EMPTY_REFS, status: "failed" } : EMPTY_REFS;
}

export type { VcsRef };
