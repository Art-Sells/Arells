const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { loadEnvConfig } = require('@next/env');
const ts = require('typescript');

const SYNC_INTERVAL_MS = 5 * 60_000;
const FEED_INTERVAL_MS = 30_000;

async function main() {
  if (process.env.NODE_ENV && process.env.NODE_ENV !== 'development') {
    throw new Error('This command only runs in development.');
  }
  process.chdir(path.join(__dirname, '..'));
  process.env.NODE_ENV = 'development';
  loadEnvConfig(process.cwd(), true);

  // Load the app's TypeScript services without opening a browser or starting a server.
  require.extensions['.ts'] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: filename,
    });
    module._compile(outputText, filename);
  };
  const { getGrokFeedTextProvider } = require('../src/lib/server/agentFeedText');
  const provider = getGrokFeedTextProvider();

  const { syncPublicPortfolioSnapshots } = require('../src/lib/server/publicPortfolios');
  const { generatePublicPortfolioFeed, readPublicPortfolioFeed } = require('../src/lib/server/publicPortfolioFeed');
  async function syncPortfolios() {
    const sync = await syncPublicPortfolioSnapshots();
    console.log('[local conversations] Portfolio sync:', JSON.stringify(sync));
  }
  async function updateFeed(options) {
    if (!provider) throw new Error('Configure a server-side Grok API key to publish discussions.');
    const result = await generatePublicPortfolioFeed(provider, options);
    console.log('[local conversations] Feed update:', JSON.stringify(result));
    return result;
  }

  if (process.argv.includes('--watch')) {
    let nextSync = 0;
    for (;;) {
      const started = Date.now();
      let nextFeed = nextSync;
      try {
        if (started >= nextSync) {
          nextSync = started + SYNC_INTERVAL_MS;
          nextFeed = nextSync;
          await syncPortfolios();
        }
        const result = await updateFeed({ intervalMs: FEED_INTERVAL_MS, maxWorkMs: 50_000, singleUpdate: true });
        if (result.status === 'published') {
          nextFeed = Math.max(started + FEED_INTERVAL_MS, Date.now());
        } else if (result.status === 'busy' || result.status === 'already-ran') {
          nextFeed = Date.now() + FEED_INTERVAL_MS;
        }
      } catch (error) {
        reportError(error);
      }
      await delay(Math.max(0, Math.min(nextSync, nextFeed) - Date.now()));
    }
  }

  await syncPortfolios();
  await updateFeed();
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
