/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    const assetPaths = [
      'bitcoin',
      'ethereum',
      'xrp',
      'bnb',
      'solana',
      'tron',
      'dogecoin',
      'cardano',
      'stellar',
      'bitcoin-cash',
      'chainlink',
      'nvidia',
      'apple',
      'alphabet',
      'microsoft',
      'amazon',
      'spacex',
      'thebitcoinalienreport',
    ];
    return [
      { source: '/analytics-internal', destination: '/metrics', permanent: true },
      { source: '/my-portfolio', destination: '/', permanent: true },
      { source: '/earn-money-weekly', destination: '/', permanent: true },
      { source: '/my-account', destination: '/', permanent: true },
      { source: '/my-account/:path*', destination: '/', permanent: true },
      { source: '/thebitcoinalienrace', destination: '/', permanent: true },
      { source: '/thebitcoinalienrace/:date', destination: '/', permanent: true },
      ...assetPaths.flatMap((path) => [
        { source: `/${path}`, destination: '/', permanent: true },
        { source: `/${path}/:path*`, destination: '/', permanent: true },
      ]),
    ];
  },
  async headers() {
    return [
      {
        source: '/ArellsFavicon.ico',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, must-revalidate' }],
      },
      {
        source: '/ArellsIcon.png',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, must-revalidate' }],
      },
    ];
  },
  webpack: (config, { isServer, webpack }) => {
    config.experiments = {
      asyncWebAssembly: true,
      syncWebAssembly: true,
      layers: true,
    };

    config.module.rules.push({
      test: /\.wasm$/,
      type: 'webassembly/async',
    });

    // Server-only: Amplify often omits custom env from the API Lambda at runtime. Values present during `next build`
    // are inlined so S3, credentials, SES From addresses, and AUTH_JWT_SECRET match local behavior. Client bundles do not use this block.
    if (isServer) {
      const defs = {};

      const bucket =
        process.env.S3_BUCKET_NAME?.trim() ||
        process.env.AWS_S3_BUCKET?.trim() ||
        process.env.S3_BUCKET?.trim();
      if (bucket) {
        defs['process.env.S3_BUCKET_NAME'] = JSON.stringify(bucket);
      }

      const region =
        process.env.WS_REGION?.trim() ||
        process.env.AWS_REGION?.trim() ||
        process.env.AWS_DEFAULT_REGION?.trim();
      if (region) {
        defs['process.env.WS_REGION'] = JSON.stringify(region);
      }

      const accessKeyId =
        process.env.WS_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim();
      if (accessKeyId) {
        defs['process.env.WS_ACCESS_KEY_ID'] = JSON.stringify(accessKeyId);
      }

      const secretAccessKey =
        process.env.WS_SECRET_ACCESS_KEY?.trim() || process.env.AWS_SECRET_ACCESS_KEY?.trim();
      if (secretAccessKey) {
        defs['process.env.WS_SECRET_ACCESS_KEY'] = JSON.stringify(secretAccessKey);
      }

      const verifyEmailFrom = process.env.VERIFY_EMAIL_FROM?.trim();
      if (verifyEmailFrom) {
        defs['process.env.VERIFY_EMAIL_FROM'] = JSON.stringify(verifyEmailFrom);
      }
      const passwordResetFrom = process.env.PASSWORD_RESET_FROM?.trim();
      if (passwordResetFrom) {
        defs['process.env.PASSWORD_RESET_FROM'] = JSON.stringify(passwordResetFrom);
      }

      const authJwtSecret = process.env.AUTH_JWT_SECRET?.trim();
      if (authJwtSecret && authJwtSecret.length >= 16) {
        defs['process.env.AUTH_JWT_SECRET'] = JSON.stringify(authJwtSecret);
      }

      const googleClientId =
        process.env.GOOGLE_CLIENT_ID?.trim() ||
        process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim();
      if (googleClientId) {
        defs['process.env.GOOGLE_CLIENT_ID'] = JSON.stringify(googleClientId);
        defs['process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID'] = JSON.stringify(googleClientId);
      }

      const massiveApiKey = process.env.MASSIVE_API_KEY?.trim();
      if (massiveApiKey) {
        defs['process.env.MASSIVE_API_KEY'] = JSON.stringify(massiveApiKey);
      }

      const stockFitApiKey = process.env.STOCKFIT_API_KEY?.trim();
      if (stockFitApiKey) {
        defs['process.env.STOCKFIT_API_KEY'] = JSON.stringify(stockFitApiKey);
      }

      const coingeckoApiKey = process.env.COINGECKO_API_KEY?.trim();
      if (coingeckoApiKey) {
        defs['process.env.COINGECKO_API_KEY'] = JSON.stringify(coingeckoApiKey);
      }

      const stripeSecretKey = process.env.STRIPE_SECRET_KEY?.trim();
      if (stripeSecretKey) {
        defs['process.env.STRIPE_SECRET_KEY'] = JSON.stringify(stripeSecretKey);
      }
      const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
      if (stripeWebhookSecret) {
        defs['process.env.STRIPE_WEBHOOK_SECRET'] = JSON.stringify(stripeWebhookSecret);
      }

      /*
       * Grok: do NOT DefinePlugin-replace process.env.GROK_API_KEY.
       * Replacing it baked the build-time value forever, so fixing the Amplify Console
       * key did nothing until rebuild — and a wrong bake kept returning "Incorrect API key".
       * Inline a fallback name only; runtime GROK_API_KEY / XAI_API_KEY win when present.
       */
      const normalizeSecret = (raw) => {
        if (!raw) return '';
        let k = String(raw).trim();
        if (
          (k.startsWith('"') && k.endsWith('"')) ||
          (k.startsWith("'") && k.endsWith("'"))
        ) {
          k = k.slice(1, -1).trim();
        }
        if (/^bearer\s+/i.test(k)) k = k.replace(/^bearer\s+/i, '').trim();
        return k;
      };
      const grokApiKey = normalizeSecret(
        process.env.GROK_API_KEY || process.env.XAI_API_KEY
      );
      if (grokApiKey) {
        defs['process.env.ARELLS_GROK_API_KEY_BUILD'] = JSON.stringify(grokApiKey);
      }

      const agentConfig = Object.fromEntries([
        'INVESTMENT_CONNECTIONS_ORIGIN',
        'INVESTMENT_CONNECTIONS_ENCRYPTION_KEY',
        'SNAPTRADE_CLIENT_ID',
        'SNAPTRADE_CONSUMER_KEY',
        'AGENT_FEED_JOB_SECRET',
        'AGENT_FEED_GROK_API_KEY',
        'AGENT_FEED_GROK_MODEL',
        'AGENT_FEED_CADENCE_MINUTES',
        'AGENT_FEED_MAX_DAILY_CALLS',
        'AGENT_FEED_POSTS_PER_RUN',
        'AGENT_FEED_MAX_REPLIES',
        'AGENT_FEED_PROFILE_POOL',
        'AGENT_FEED_SNAPSHOTS_PER_RUN',
        'AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN',
        'AGENT_FEED_SNAPSHOT_MAX_AGE_HOURS',
        'PUBLIC_PORTFOLIO_FEED_CADENCE_MINUTES',
        'PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS',
        'PUBLIC_PORTFOLIO_FEED_POSTS_PER_RUN',
        'PUBLIC_PORTFOLIO_FEED_POST_SPACING_SECONDS',
        'PUBLIC_PORTFOLIO_FEED_SNAPSHOTS_PER_RUN',
      ].flatMap((key) => {
        const value = process.env[key]?.trim();
        return value ? [[key, value]] : [];
      }));
      if (Object.keys(agentConfig).length) {
        defs['process.env.ARELLS_AGENTS_BUILD_CONFIG'] = JSON.stringify(JSON.stringify(agentConfig));
      }

      if (Object.keys(defs).length > 0) {
        config.plugins.push(new webpack.DefinePlugin(defs));
      }
    }

    return config;
  },
};

export default nextConfig;