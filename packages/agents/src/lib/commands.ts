/** Running client-runtime commands, with a failure turned into an error in its own words. */
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";

export async function settle<A, E>(result: Promise<AsyncResult.AsyncResult<A, E>>): Promise<A> {
  const settled = await result;
  if (AsyncResult.isSuccess(settled)) return settled.value;
  if (!AsyncResult.isFailure(settled)) throw new Error("The request did not finish.");
  throw new Error(failureText(squashAtomCommandFailure(settled)) ?? String(settled.cause));
}

/** A failure's own words: its `detail`, else its `message`. */
function failureText(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const detail = "detail" in error ? error.detail : undefined;
  if (typeof detail === "string" && detail !== "") return detail;
  const message = "message" in error ? error.message : undefined;
  return typeof message === "string" && message !== "" ? message : undefined;
}
