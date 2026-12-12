/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pack Bitcoin alien compose JPEGs into API Lambdas (Amplify otherwise ENOENT on /tmp/app/public/...).
  experimental: {
    outputFileTracingIncludes: {
      '/api/user/alien-compose': ['./src/server-data/alien-compose/**/*'],
      '/api/user/alien-generate': ['./src/server-data/alien-compose/**/*'],
      '/api/user/alien-videos': ['./src/server-data/alien-compose/**/*'],
    },
  },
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
      const stripePriceCg = process.env.STRIPE_PRICE_CHARACTER_GENERATION?.trim();
      if (stripePriceCg) {
        defs['process.env.STRIPE_PRICE_CHARACTER_GENERATION'] = JSON.stringify(stripePriceCg);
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
        console.log(
          `[next.config] Grok build fallback set (len=${grokApiKey.length}, prefix=${grokApiKey.slice(0, 4)})`
        );
      } else {
        console.warn(
          '[next.config] GROK_API_KEY missing at build — runtime Amplify env must supply it'
        );
      }
      const grokImageModel = process.env.GROK_IMAGE_MODEL?.trim();
      if (grokImageModel) {
        defs['process.env.GROK_IMAGE_MODEL'] = JSON.stringify(grokImageModel);
      }
      const grokVideoModel = process.env.GROK_VIDEO_MODEL?.trim();
      if (grokVideoModel) {
        defs['process.env.GROK_VIDEO_MODEL'] = JSON.stringify(grokVideoModel);
      }
      const grokVideoResolution = process.env.GROK_VIDEO_RESOLUTION?.trim();
      if (grokVideoResolution) {
        defs['process.env.GROK_VIDEO_RESOLUTION'] = JSON.stringify(grokVideoResolution);
      }

      /* Non-secret Lambda name — must be inlined; Amplify often drops custom runtime env. */
      const alienGenerateWorker =
        process.env.ALIEN_GENERATE_WORKER_FUNCTION_NAME?.trim();
      if (alienGenerateWorker) {
        defs['process.env.ALIEN_GENERATE_WORKER_FUNCTION_NAME'] =
          JSON.stringify(alienGenerateWorker);
      }
      const alienGenerateAllowClient =
        process.env.ALIEN_GENERATE_ALLOW_CLIENT?.trim();
      if (alienGenerateAllowClient) {
        defs['process.env.ALIEN_GENERATE_ALLOW_CLIENT'] =
          JSON.stringify(alienGenerateAllowClient);
      }

      if (Object.keys(defs).length > 0) {
        config.plugins.push(new webpack.DefinePlugin(defs));
      }
    }

    return config;
  },
};

export default nextConfig;