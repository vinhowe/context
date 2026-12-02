// `pnpm crashes`, on neutron (crashes.ts says what it reads and its options).
import { crashesReport } from "./crashes";

console.log(crashesReport(process.argv.slice(2)).join("\n"));
