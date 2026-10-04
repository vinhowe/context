// `pnpm usage`, on neutron (report.ts says what it reads and its options).
import { report } from "./report";

console.log(report(process.argv.slice(2)).join("\n"));
