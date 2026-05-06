const { runScript } = require('./shared');

async function run() {
  await runScript("scanner.js");
  await Promise.all([
    runScript("refine.js"),
    runScript("novice.js"),
  ]);
}

run().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(`[scanner-runner] Failed: ${message}`);
  process.exit(1);
});
