const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { loadEnvConfig } = require('@next/env');
const ts = require('typescript');

const SYNC_INTERVAL_MS = 30_000;
const FEED_INTERVAL_MS = 5_000;
const RETRY_REVISION = 'qa-agents-active-v8';

function installTsLoader() {
  require.extensions['.ts'] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: filename,
    });
    module._compile(outputText, filename);
  };
}

/** Drop cached src/lib modules so watch mode picks up feed/prompt edits without a full restart. */
function clearAppLibCache() {
  if (!require.cache) return;
  const root = path.join(process.cwd(), 'src');
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(root + path.sep) || id.startsWith(root + '/')) delete require.cache[id];
  }
}

function loadServices() {
  clearAppLibCache();
  const { getGrokFeedTextProvider } = require('../src/lib/server/agentFeedText');
  const { syncPublicPortfolioSnapshots } = require('../src/lib/server/publicPortfolios');
  const { generatePublicPortfolioFeed, readPublicPortfolioFeed } = require('../src/lib/server/publicPortfolioFeed');
  const { generateAgentFeed } = require('../src/lib/server/agentConversations');
  return {
    provider: getGrokFeedTextProvider(undefined, 'public-feed'),
    syncPublicPortfolioSnapshots,
    generateAgentFeed,
    generatePublicPortfolioFeed,
    readPublicPortfolioFeed,
  };
}

async function main() {
  if (process.env.NODE_ENV && process.env.NODE_ENV !== 'development') {
    throw new Error('This command only runs in development.');
  }
  process.chdir(path.join(__dirname, '..'));
  process.env.NODE_ENV = 'development';
  loadEnvConfig(process.cwd(), true);
  installTsLoader();

  async function syncPortfolios() {
    const { syncPublicPortfolioSnapshots } = loadServices();
    const sync = await syncPublicPortfolioSnapshots();
    console.log('[local conversations] Portfolio sync:', JSON.stringify(sync));
  }
  async function updateFeed(options) {
    const { provider, generateAgentFeed, generatePublicPortfolioFeed } = loadServices();
    if (!provider) throw new Error('Configure a server-side Grok API key to publish discussions.');
    // Connected members post first on every tick; a member failure must not block public discussions.
    const members = await generateAgentFeed(provider).catch((error) => {
      console.error('[local conversations] Member publication failed:', error?.message ?? error);
      return null;
    });
    console.log('[local conversations] Member publication:', JSON.stringify(members));
    const result = await generatePublicPortfolioFeed(provider, {
      ...options,
      postSpacingMs: FEED_INTERVAL_MS,
      retryRevision: RETRY_REVISION,
      onDraftRejected: (reason) => console.log('[local conversations] Draft rejected:', reason),
    });
    console.log('[local conversations] Feed update:', JSON.stringify(result));
    return result;
  }

  if (process.argv.includes('--watch')) {
    let nextSync = 0;
    let nextFeed = 0;
    let syncInFlight = null;
    for (;;) {
      // Never await sync here — a multi-minute portfolio sync was swallowing the 5s feed ticks.
      if (Date.now() >= nextSync && !syncInFlight) {
        nextSync = Date.now() + SYNC_INTERVAL_MS;
        syncInFlight = syncPortfolios()
          .catch(reportError)
          .finally(() => { syncInFlight = null; });
      }

      if (Date.now() >= nextFeed) {
        // A slow generation can miss a slot, but this loop never starts overlapping runs.
        nextFeed = Date.now() + FEED_INTERVAL_MS;
        try {
          const result = await updateFeed({ intervalMs: FEED_INTERVAL_MS, maxWorkMs: 50_000, singleUpdate: true });
          // Keep the five-second cadence even after a cap miss; a new local retryRevision clears calls.
          if (result.status === 'daily-cap') nextFeed = Date.now() + FEED_INTERVAL_MS;
        } catch (error) {
          const { provider } = loadServices();
          if (!provider) nextFeed = Math.max(nextFeed, nextSync);
          reportError(error);
        }
      }
      await delay(Math.max(0, Math.min(nextSync, nextFeed) - Date.now()));
    }
  }

  await syncPortfolios();
  await updateFeed();
  const { readPublicPortfolioFeed } = loadServices();
  const { posts } = await readPublicPortfolioFeed({});
  console.log(`Discussions available to local Home: ${posts.length}`);
  if (!posts.length) process.exitCode = 1;
}

function reportError(error) {
  // AWS SDK errors can include the endpoint and bucket name; keep output to the error code.
  console.error('[local conversations]', error?.code ?? (error instanceof Error && error.message.startsWith('This command')
    ? error.message
    : error instanceof Error && error.message.startsWith('Configure a server-side Grok')
      ? error.message : 'Portfolio sync or feed update failed.'));
}

if (process.connected) process.once('disconnect', () => process.exit(process.exitCode ?? 0));
main().catch((error) => {
  reportError(error);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
