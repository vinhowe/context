// LiveStore's leader (docs/livestore.md): the log kept in the page's storage, and synced with the
// hub, for every window of the page (their sessions share it through the shared worker).
import { makeWorker } from "@livestore/adapter-web/worker";
import { makeHubSync } from "$shared/livestore/hubsync";
import { schema } from "$shared/livestore/schema";

// (A hub whose log was started again: sync stops, and the copy here stays; never thrown away.)
makeWorker({ schema, sync: { backend: makeHubSync(), onBackendIdMismatch: "ignore" } });
