import { prisma } from "@axon/db";
import { loadEdition } from "../edition/load.js";
import { runCli } from "./run.js";

let exitCode = 1;
try {
  await loadEdition();
  const result = await runCli(prisma, process.argv.slice(2));
  if (result.stderr) process.stderr.write(`${result.stderr}\n`);
  if (result.stdout) process.stdout.write(`${result.stdout}\n`);
  exitCode = result.exitCode;
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
} finally {
  await prisma.$disconnect();
}
// Ends here in every case: an edition with paid add-ons has opened queue connections by now.
process.exit(exitCode);
