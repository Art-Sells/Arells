const fs = require('node:fs');
const path = require('node:path');
const { loadEnvConfig } = require('@next/env');
const ts = require('typescript');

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
  if (!provider) throw new Error('Configure a server-side Grok API key first.');

  const { syncPublicPortfolioSnapshots } = require('../src/lib/server/publicPortfolios');
  const { generatePublicPortfolioFeed, readPublicPortfolioFeed } = require('../src/lib/server/publicPortfolioFeed');
  const sync = await syncPublicPortfolioSnapshots();
  console.log('Sync:', JSON.stringify(sync));
  const result = await generatePublicPortfolioFeed(provider);
  console.log('Publish:', JSON.stringify(result));
  const { posts } = await readPublicPortfolioFeed({});
  console.log(`Discussions available to local Home: ${posts.length}`);
  if (!posts.length) process.exitCode = 1;
}

main().catch((error) => {
  // AWS SDK errors can include the endpoint and bucket name; keep output to the error code.
  console.error(error?.code ?? (error instanceof Error && error.message.startsWith('This command')
    ? error.message
    : error instanceof Error && error.message.startsWith('Configure a server-side Grok')
      ? error.message : 'Local portfolio publishing failed.'));
  process.exitCode = 1;
});
