export * from "./core.ts";
export { detectActor, type ActorProvenance } from "./actor.ts";
export { applyCopyDecisionsToCatalog, type ApplyCopyResult } from "./apply-copy.ts";
export {
  IssueAssetStore,
  IssueStore,
  currentGitBranch,
  currentGitCommit,
  defaultActor,
  defaultDevice,
  resolveGitCommit,
  resolveGitCommonDir,
  resolveIssuesDir,
} from "./store.ts";
export { DEFAULT_ISSUES_REF, syncIssuesWithGit, type GitSyncOptions, type GitSyncResult } from "./git-sync.ts";
