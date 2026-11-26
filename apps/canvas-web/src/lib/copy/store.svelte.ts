import { initialCatalog } from "virtual:copy-catalog";
import { createCopyStore } from "@context/dev-review";

export const copyStore = createCopyStore(initialCatalog);
