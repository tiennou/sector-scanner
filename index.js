const cron = require('node-cron');
const fs = require('fs').promises;
const path = require('path');
const { getConfig, formatDuration, runScript } = require('./shared');

const DEFAULT_SCAN_CRON_EXPRESSION = '0 3,15 * * *';
const DEFAULT_HEARTBEAT_CRON_EXPRESSION = '0 * * * *';
const DEFAULT_SCHEDULED_SCAN_MIN_GAP_HOURS = 6;
const STATE_FILE_PATH = process.env.SCANNER_STATE_FILE ?? '/app/data/.scanner-state.json';

let scanCronExpression = DEFAULT_SCAN_CRON_EXPRESSION;
let heartbeatCronExpression = DEFAULT_HEARTBEAT_CRON_EXPRESSION;
let scheduledScanMinGapMs = DEFAULT_SCHEDULED_SCAN_MIN_GAP_HOURS * 60 * 60 * 1000;

async function loadSchedulerConfig() {
  const config = await getConfig();
  const scannerConfig = config?.configs?.['sector-scanner'] ?? {};

  if (typeof scannerConfig['schedule-cron'] === 'string' && scannerConfig['schedule-cron'].trim().length > 0) {
    scanCronExpression = scannerConfig['schedule-cron'].trim();
  }
  if (typeof scannerConfig['heartbeat-cron'] === 'string' && scannerConfig['heartbeat-cron'].trim().length > 0) {
    heartbeatCronExpression = scannerConfig['heartbeat-cron'].trim();
  }
  if (Number.isFinite(scannerConfig['schedule-min-gap-hours']) && scannerConfig['schedule-min-gap-hours'] >= 0) {
    scheduledScanMinGapMs = scannerConfig['schedule-min-gap-hours'] * 60 * 60 * 1000;
  }
}

let scanRunning = false;
let lastRunTimestamp = null;
let lastSuccessTimestamp = null;
let lastErrorTimestamp = null;
async function loadState() {
  try {
    const raw = await fs.readFile(STATE_FILE_PATH, 'utf8');
    const state = JSON.parse(raw);
    lastRunTimestamp = Number.isFinite(state.lastRunTimestamp) ? state.lastRunTimestamp : null;
    lastSuccessTimestamp = Number.isFinite(state.lastSuccessTimestamp) ? state.lastSuccessTimestamp : null;
    lastErrorTimestamp = Number.isFinite(state.lastErrorTimestamp) ? state.lastErrorTimestamp : null;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      console.error(`[scanner-scheduler] Failed to load state file: ${message}`);
    }
  }
}

async function persistState() {
  const directory = path.dirname(STATE_FILE_PATH);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(STATE_FILE_PATH, JSON.stringify({
    lastRunTimestamp,
    lastSuccessTimestamp,
    lastErrorTimestamp,
  }));
}

async function runScanCycle(trigger) {
  if (scanRunning) {
    console.log(`[scanner-scheduler] Previous ${trigger} cycle still running; skip`);
    return;
  }

  const now = Date.now();
  if (trigger === "scheduled" && lastRunTimestamp !== null && (now - lastRunTimestamp) < scheduledScanMinGapMs) {
    const age = formatDuration(now - lastRunTimestamp);
    console.log(`[scanner-scheduler] Skipping scheduled cycle; last run was ${age} ago`);
    return;
  }

  scanRunning = true;
  const startedAt = now;
  console.log(`[scanner-scheduler] Starting ${trigger} scan`);

  try {
    await runScript("run.js");

    lastSuccessTimestamp = Date.now();
    lastErrorTimestamp = null;
    lastRunTimestamp = lastSuccessTimestamp;
    console.log(`[scanner-scheduler] Cycle succeeded in ${formatDuration(lastSuccessTimestamp - startedAt)}`);
  } catch (error) {
    lastErrorTimestamp = Date.now();
    lastRunTimestamp = lastErrorTimestamp;
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`[scanner-scheduler] Cycle failed after ${formatDuration(lastErrorTimestamp - startedAt)}: ${message}`);
  } finally {
    await persistState();
    scanRunning = false;
  }
}

async function main() {
  console.log(`[scanner-scheduler] Started`);
  await loadSchedulerConfig();
  await loadState();
  await runScanCycle("startup");

  cron.schedule(scanCronExpression, () => {
    runScanCycle("scheduled");
  });

  cron.schedule(heartbeatCronExpression, () => {
    const now = Date.now();
    const lastSuccess = lastSuccessTimestamp === null ? "never" : `${formatDuration(now - lastSuccessTimestamp)} ago`;
    const lastError = lastErrorTimestamp === null ? "none" : `${formatDuration(now - lastErrorTimestamp)} ago`;
    console.log(`[scanner-scheduler] Heartbeat | last success: ${lastSuccess} | last error: ${lastError}`);
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(`[scanner-scheduler] Fatal error: ${message}`);
  process.exit(1);
});