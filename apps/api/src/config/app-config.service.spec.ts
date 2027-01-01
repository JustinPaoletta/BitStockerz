import { AppConfigService, loadAppConfig } from './app-config.service';

describe('loadAppConfig', () => {
  it('uses safe defaults when optional env vars are not set', () => {
    const config = loadAppConfig({});

    expect(config.server.port).toBe(4000);
    expect(config.server.nodeEnv).toBe('development');
    expect(config.server.corsAllowedOrigins).toEqual(['http://localhost:4200']);
    expect(config.server.errorTestEnabled).toBe(false);
    expect(config.server.openApiEnabled).toBe(true);
    expect(config.server.iosAssociatedAppIds).toEqual([]);
    expect(config.logging.level).toBe('info');
    expect(config.logging.writeToFile).toBe(false);
    expect(config.logging.filePath).toBe('logs/api.log');
    expect(config.readiness.timeoutMs).toBe(1500);
    expect(config.dependencies.databaseUrl).toBeUndefined();
    expect(config.dependencies.marketDataHealthUrl).toBeUndefined();
    expect(config.marketData).toEqual({
      staleEquityDailyMs: 172_800_000,
      staleCryptoDailyMs: 129_600_000,
      staleCryptoHourlyMs: 7_200_000,
      liveEnabled: false,
      circuitFailures: 3,
      circuitCooldownMs: 60_000,
    });
    expect(config.cache).toEqual({
      enabled: true,
      candlesTtlMs: 60_000,
      symbolsTtlMs: 60_000,
      maxEntries: 500,
    });
    expect(config.metrics.enabled).toBe(true);
    expect(config.backtest).toEqual({
      timeoutMs: 5_000,
      maxBars: 10_000,
      maxSeriesCells: 250_000,
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 10,
    });
    expect(config.trading).toEqual({
      paperStartingBalance: '100000.00',
      maxOrderNotional: '25000',
      maxPositionPct: '25',
      minCashRemaining: '0',
    });
    expect(config.ai).toEqual({
      enabled: false,
      provider: 'openai',
      model: 'gpt-4.1-mini',
      dailyCallLimit: 20,
      timeoutMs: 15_000,
      maxRetries: 1,
      maxOutputTokens: 1200,
      maxContextChars: 12_000,
      logContent: false,
      openaiApiKey: undefined,
      diffSuggestionsEnabled: false,
    });
    expect(config.auth).toEqual({
      sessionTtlSeconds: 43200,
      challengeTtlSeconds: 300,
      oauthStateTtlSeconds: 300,
      rateLimitWindowMs: 60000,
      rateLimitMaxRequests: 30,
      devEmailEnabled: true,
      legacyWebauthnEnabled: true,
      webauthnRpId: 'localhost',
      webauthnRpName: 'BitStockerz',
      webauthnAllowedOrigins: [],
      oauthBrowserCallbackUrl: undefined,
      googleClientId: undefined,
      googleClientSecret: undefined,
      googleRedirectUri: undefined,
      appleClientId: undefined,
      appleTeamId: undefined,
      appleKeyId: undefined,
      applePrivateKey: undefined,
      appleRedirectUri: undefined,
    });
  });

  it('accepts exact iOS App IDs with explicit prefixes and removes duplicates', () => {
    const app = 'ABCDE12345.com.bitstockerz.research.staging';
    const otherApp = 'ZYXWV54321.com.bitstockerz.research';
    expect(
      loadAppConfig({
        IOS_ASSOCIATED_APP_IDS: ` ${app}, ${otherApp},${app} `,
      }).server.iosAssociatedAppIds,
    ).toEqual([app, otherApp]);
    expect(
      loadAppConfig({ IOS_ASSOCIATED_APP_IDS: ' ' }).server.iosAssociatedAppIds,
    ).toEqual([]);
  });

  it.each([
    'com.bitstockerz.research',
    'abcde12345.com.bitstockerz.research',
    'ABCDE12345.com.bitstockerz.*',
    'ABCDE12345.com..bitstockerz',
    'ABCDE12345.com.bitstockerz.research/extra',
    'ABCDE12345.com.bitstockerz.research,',
  ])('rejects an invalid iOS association list: %s', (value) => {
    expect(() => loadAppConfig({ IOS_ASSOCIATED_APP_IDS: value })).toThrow(
      'IOS_ASSOCIATED_APP_IDS',
    );
  });

  it('parses valid overrides from environment', () => {
    const config = loadAppConfig({
      NODE_ENV: 'production',
      PORT: '4100',
      LOG_LEVEL: 'warn',
      LOG_TO_FILE: 'true',
      LOG_FILE_PATH: '/tmp/api.log',
      READINESS_TIMEOUT_MS: '2500',
      DATABASE_URL: 'mysql://localhost:3306/bitstockerz',
      CORS_ALLOWED_ORIGINS: 'https://app.bitstockerz.test',
      MARKET_DATA_HEALTH_URL: 'https://market-data.example.com/health',
      AUTH_SESSION_TTL_SECONDS: '7200',
      AUTH_CHALLENGE_TTL_SECONDS: '180',
      AUTH_OAUTH_STATE_TTL_SECONDS: '240',
      AUTH_RATE_LIMIT_WINDOW_MS: '45000',
      AUTH_RATE_LIMIT_MAX_REQUESTS: '15',
      WEBAUTHN_RP_ID: 'api.bitstockerz.test',
      WEBAUTHN_RP_NAME: 'BitStockerz Test',
      WEBAUTHN_ALLOWED_ORIGINS:
        'https://app.bitstockerz.test,http://localhost:4200',
      GOOGLE_OAUTH_CLIENT_ID: 'google-client-id',
      GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret',
      GOOGLE_OAUTH_REDIRECT_URI:
        'https://api.bitstockerz.test/api/auth/oauth/google/callback',
      APPLE_OAUTH_CLIENT_ID: 'apple-client-id',
      APPLE_OAUTH_TEAM_ID: 'APPLETEAM',
      APPLE_OAUTH_KEY_ID: 'APPLEKEY',
      APPLE_OAUTH_PRIVATE_KEY:
        '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
      APPLE_OAUTH_REDIRECT_URI:
        'https://api.bitstockerz.test/api/auth/oauth/apple/callback',
      MARKET_DATA_STALE_EQUITY_DAILY_MS: '86400000',
      MARKET_DATA_STALE_CRYPTO_DAILY_MS: '108000000',
      MARKET_DATA_STALE_CRYPTO_HOURLY_MS: '3600000',
      MARKET_DATA_LIVE_ENABLED: 'true',
      MARKET_DATA_CIRCUIT_FAILURES: '5',
      MARKET_DATA_CIRCUIT_COOLDOWN_MS: '120000',
      CACHE_ENABLED: 'false',
      CACHE_CANDLES_TTL_MS: '30000',
      CACHE_SYMBOLS_TTL_MS: '45000',
      CACHE_MAX_ENTRIES: '250',
      METRICS_ENABLED: 'false',
      BACKTEST_TIMEOUT_MS: '7500',
      BACKTEST_MAX_BARS: '20000',
      BACKTEST_MAX_SERIES_CELLS: '500000',
      BACKTEST_RATE_LIMIT_WINDOW_MS: '45000',
      BACKTEST_RATE_LIMIT_MAX_REQUESTS: '8',
      PAPER_STARTING_BALANCE: '250000.50',
      TRADING_MAX_ORDER_NOTIONAL: '50000.25',
      TRADING_MAX_POSITION_PCT: '40.125',
      TRADING_MIN_CASH_REMAINING: '1000.01',
    });

    expect(config.server).toEqual({
      host: '0.0.0.0',
      privateBetaEnabled: false,
      privateBetaMobileEnabled: false,
      privateBetaProxyKey: undefined,
      privateBetaMonitorKey: undefined,
      iosAssociatedAppIds: [],
      port: 4100,
      nodeEnv: 'production',
      corsAllowedOrigins: ['https://app.bitstockerz.test'],
      trustedProxyCidrs: [],
      errorTestEnabled: false,
      openApiEnabled: false,
    });
    expect(config.marketData).toEqual({
      staleEquityDailyMs: 86_400_000,
      staleCryptoDailyMs: 108_000_000,
      staleCryptoHourlyMs: 3_600_000,
      liveEnabled: true,
      circuitFailures: 5,
      circuitCooldownMs: 120_000,
    });
    expect(config.cache).toEqual({
      enabled: false,
      candlesTtlMs: 30_000,
      symbolsTtlMs: 45_000,
      maxEntries: 250,
    });
    expect(config.metrics.enabled).toBe(false);
    expect(config.backtest).toEqual({
      timeoutMs: 7_500,
      maxBars: 20_000,
      maxSeriesCells: 500_000,
      rateLimitWindowMs: 45_000,
      rateLimitMaxRequests: 8,
    });
    expect(config.trading).toEqual({
      paperStartingBalance: '250000.50',
      maxOrderNotional: '50000.25',
      maxPositionPct: '40.125',
      minCashRemaining: '1000.01',
    });
    expect(config.logging).toEqual({
      level: 'warn',
      nodeEnv: 'production',
      writeToFile: true,
      filePath: '/tmp/api.log',
    });
    expect(config.readiness.timeoutMs).toBe(2500);
    expect(config.dependencies).toEqual({
      databaseUrl: 'mysql://localhost:3306/bitstockerz',
      marketDataHealthUrl: 'https://market-data.example.com/health',
    });
    expect(config.auth).toEqual({
      sessionTtlSeconds: 7200,
      challengeTtlSeconds: 180,
      oauthStateTtlSeconds: 240,
      rateLimitWindowMs: 45000,
      rateLimitMaxRequests: 15,
      devEmailEnabled: false,
      legacyWebauthnEnabled: false,
      webauthnRpId: 'api.bitstockerz.test',
      webauthnRpName: 'BitStockerz Test',
      webauthnAllowedOrigins: [
        'https://app.bitstockerz.test',
        'http://localhost:4200',
      ],
      googleClientId: 'google-client-id',
      googleClientSecret: 'google-client-secret',
      googleRedirectUri:
        'https://api.bitstockerz.test/api/auth/oauth/google/callback',
      appleClientId: 'apple-client-id',
      appleTeamId: 'APPLETEAM',
      appleKeyId: 'APPLEKEY',
      applePrivateKey:
        '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
      appleRedirectUri:
        'https://api.bitstockerz.test/api/auth/oauth/apple/callback',
    });
    expect(config.jobs).toEqual({
      timeoutMs: 30000,
      schedulerEnabled: false,
      systemUserId: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('parses job runtime configuration', () => {
    const config = loadAppConfig({
      NODE_ENV: 'development',
      JOB_TIMEOUT_MS: '45000',
      INGESTION_SCHEDULER_ENABLED: 'false',
      JOBS_SYSTEM_USER_ID: 'custom-system-user',
    });

    expect(config.jobs).toEqual({
      timeoutMs: 45000,
      schedulerEnabled: false,
      systemUserId: 'custom-system-user',
    });
  });

  it('disables the ingestion scheduler in test env', () => {
    const config = loadAppConfig({
      NODE_ENV: 'test',
      INGESTION_SCHEDULER_ENABLED: 'true',
    });

    expect(config.jobs.schedulerEnabled).toBe(false);
  });

  it('enables file logging when only LOG_FILE_PATH is provided', () => {
    const config = loadAppConfig({
      LOG_FILE_PATH: '/tmp/only-path.log',
    });

    expect(config.logging.writeToFile).toBe(true);
    expect(config.logging.filePath).toBe('/tmp/only-path.log');
  });

  it('throws with clear errors for invalid values', () => {
    expect(() => {
      loadAppConfig({
        NODE_ENV: 'staging',
        PORT: 'abc',
        LOG_LEVEL: 'verbose',
        LOG_TO_FILE: 'maybe',
        READINESS_TIMEOUT_MS: '99',
        DATABASE_URL: 'not-a-url',
        MARKET_DATA_HEALTH_URL: 'ftp://example.com/health',
        AUTH_SESSION_TTL_SECONDS: '0',
        AUTH_CHALLENGE_TTL_SECONDS: '9999',
        AUTH_OAUTH_STATE_TTL_SECONDS: '0',
        AUTH_RATE_LIMIT_WINDOW_MS: '10',
        AUTH_RATE_LIMIT_MAX_REQUESTS: '0',
        WEBAUTHN_ALLOWED_ORIGINS: 'notaurl',
        GOOGLE_OAUTH_CLIENT_ID: 'google-only-client',
      });
    }).toThrow(/Invalid configuration/);
  });

  it('reports invalid optional url shapes', () => {
    expect(() => {
      loadAppConfig({
        MARKET_DATA_HEALTH_URL: 'http://',
        GOOGLE_OAUTH_REDIRECT_URI: 'not-a-url',
        WEBAUTHN_ALLOWED_ORIGINS: 'ftp://bad.example.com',
      });
    }).toThrow(/Invalid configuration/);
  });

  it('rejects invalid market-data and metrics configuration', () => {
    expect(() => {
      loadAppConfig({
        MARKET_DATA_STALE_EQUITY_DAILY_MS: '0',
        MARKET_DATA_STALE_CRYPTO_DAILY_MS: 'abc',
        MARKET_DATA_STALE_CRYPTO_HOURLY_MS: '10',
        METRICS_ENABLED: 'maybe',
      });
    }).toThrow(/Invalid configuration/);
  });

  it('rejects invalid backtest limit configuration', () => {
    expect(() => {
      loadAppConfig({
        BACKTEST_TIMEOUT_MS: '99',
        BACKTEST_MAX_BARS: '0',
        BACKTEST_MAX_SERIES_CELLS: 'unbounded',
        BACKTEST_RATE_LIMIT_WINDOW_MS: '999',
        BACKTEST_RATE_LIMIT_MAX_REQUESTS: '0',
      });
    }).toThrow(/Invalid configuration/);
  });

  it.each([
    ['PAPER_STARTING_BALANCE', '0'],
    ['PAPER_STARTING_BALANCE', '100.001'],
    ['TRADING_MAX_ORDER_NOTIONAL', '-1'],
    ['TRADING_MAX_ORDER_NOTIONAL', 'unlimited'],
    ['TRADING_MAX_POSITION_PCT', '100.0001'],
    ['TRADING_MAX_POSITION_PCT', '25.12345'],
    ['TRADING_MIN_CASH_REMAINING', '-0.01'],
    ['TRADING_MIN_CASH_REMAINING', '100.001'],
  ])('rejects invalid %s trading configuration', (name, value) => {
    expect(() => loadAppConfig({ [name]: value })).toThrow(
      /Invalid configuration/,
    );
  });

  it('accepts comma-separated webauthn origins', () => {
    const config = loadAppConfig({
      WEBAUTHN_ALLOWED_ORIGINS: 'https://app.example.com,http://localhost:4200',
    });

    expect(config.auth.webauthnAllowedOrigins).toEqual([
      'https://app.example.com',
      'http://localhost:4200',
    ]);
  });

  it('requires OpenAI credentials when AI is enabled with openai provider', () => {
    expect(() =>
      loadAppConfig({
        AI_ENABLED: 'true',
        AI_PROVIDER: 'openai',
      }),
    ).toThrow(/OPENAI_API_KEY/);

    expect(() =>
      loadAppConfig({
        AI_ENABLED: 'true',
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: 'sk-test',
        AI_MODEL: '',
      }),
    ).toThrow(/AI_MODEL/);

    const config = loadAppConfig({
      AI_ENABLED: 'true',
      AI_PROVIDER: 'stub',
      AI_DAILY_CALL_LIMIT: '5',
      AI_TIMEOUT_MS: '2000',
      AI_MAX_RETRIES: '0',
      AI_MAX_OUTPUT_TOKENS: '800',
      AI_MAX_CONTEXT_CHARS: '5000',
      AI_DIFF_SUGGESTIONS_ENABLED: 'true',
    });
    expect(config.ai).toMatchObject({
      enabled: true,
      provider: 'stub',
      dailyCallLimit: 5,
      timeoutMs: 2000,
      maxRetries: 0,
      maxOutputTokens: 800,
      maxContextChars: 5000,
      diffSuggestionsEnabled: true,
    });
  });

  it('rejects AI content logging and non-openai live provider in production', () => {
    const productionBase = {
      NODE_ENV: 'production',
      DATABASE_URL: 'mysql://localhost:3306/bitstockerz',
      CORS_ALLOWED_ORIGINS: 'https://app.example.com',
      WEBAUTHN_ALLOWED_ORIGINS: 'https://app.example.com',
    };

    expect(() =>
      loadAppConfig({
        ...productionBase,
        AI_LOG_CONTENT: 'true',
      }),
    ).toThrow(/AI_LOG_CONTENT/);

    expect(() =>
      loadAppConfig({
        ...productionBase,
        AI_ENABLED: 'true',
        AI_PROVIDER: 'stub',
      }),
    ).toThrow(/AI_PROVIDER must be openai/);

    expect(() =>
      loadAppConfig({
        AI_PROVIDER: 'anthropic',
      }),
    ).toThrow(/AI_PROVIDER must be one of/);
  });

  it('rejects disabled production auth hardening flags', () => {
    const productionBase = {
      NODE_ENV: 'production',
      DATABASE_URL: 'mysql://localhost:3306/bitstockerz',
      CORS_ALLOWED_ORIGINS: 'https://app.example.com',
      WEBAUTHN_ALLOWED_ORIGINS: 'https://app.example.com',
    };

    expect(() =>
      loadAppConfig({
        ...productionBase,
        AUTH_DEV_EMAIL_ENABLED: 'true',
      }),
    ).toThrow(/AUTH_DEV_EMAIL_ENABLED must be false in production/);

    expect(() =>
      loadAppConfig({
        ...productionBase,
        AUTH_LEGACY_WEBAUTHN_ENABLED: 'true',
      }),
    ).toThrow(/AUTH_LEGACY_WEBAUTHN_ENABLED must be false in production/);

    expect(() =>
      loadAppConfig({
        ...productionBase,
        ERROR_TEST_ENABLED: 'true',
      }),
    ).toThrow(/ERROR_TEST_ENABLED must be false in production/);
  });

  it('rejects missing production CORS and database settings', () => {
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
      }),
    ).toThrow(/DATABASE_URL is required in production/);

    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'mysql://localhost:3306/bitstockerz',
        CORS_ALLOWED_ORIGINS: 'https://*.example.com',
        WEBAUTHN_ALLOWED_ORIGINS: 'https://app.example.com',
      }),
    ).toThrow(/wildcards/);
  });

  it('accepts live OpenAI configuration', () => {
    const config = loadAppConfig({
      AI_ENABLED: 'true',
      AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-live',
      AI_MODEL: 'gpt-4.1-mini',
    });
    expect(config.ai).toMatchObject({
      enabled: true,
      provider: 'openai',
      model: 'gpt-4.1-mini',
      openaiApiKey: 'sk-live',
    });
  });
});

describe('AppConfigService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('constructs from process.env and exposes typed getters', () => {
    process.env.NODE_ENV = 'test';
    process.env.PORT = '4300';
    process.env.LOG_LEVEL = 'debug';
    process.env.LOG_TO_FILE = 'true';
    process.env.LOG_FILE_PATH = '/tmp/config-service.log';
    process.env.READINESS_TIMEOUT_MS = '2100';
    process.env.DATABASE_URL = 'postgres://localhost:5432/bitstockerz';
    process.env.MARKET_DATA_HEALTH_URL =
      'https://market-data.example.com/health';
    process.env.AUTH_SESSION_TTL_SECONDS = '5400';
    process.env.AUTH_CHALLENGE_TTL_SECONDS = '150';
    process.env.AUTH_OAUTH_STATE_TTL_SECONDS = '180';
    process.env.AUTH_RATE_LIMIT_WINDOW_MS = '30000';
    process.env.AUTH_RATE_LIMIT_MAX_REQUESTS = '12';
    process.env.WEBAUTHN_RP_ID = 'localhost';
    process.env.WEBAUTHN_RP_NAME = 'BitStockerz Local';
    process.env.WEBAUTHN_ALLOWED_ORIGINS = 'http://localhost:4200';
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'google-client-id';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'google-client-secret';
    process.env.GOOGLE_OAUTH_REDIRECT_URI =
      'http://localhost:4000/api/auth/oauth/google/callback';
    process.env.APPLE_OAUTH_CLIENT_ID = 'apple-client-id';
    process.env.APPLE_OAUTH_TEAM_ID = 'APPLETEAM';
    process.env.APPLE_OAUTH_KEY_ID = 'APPLEKEY';
    process.env.APPLE_OAUTH_PRIVATE_KEY =
      '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----';
    process.env.APPLE_OAUTH_REDIRECT_URI =
      'http://localhost:4000/api/auth/oauth/apple/callback';

    const service = new AppConfigService();

    expect(service.server).toEqual({
      host: '0.0.0.0',
      privateBetaEnabled: false,
      privateBetaMobileEnabled: false,
      privateBetaProxyKey: undefined,
      privateBetaMonitorKey: undefined,
      iosAssociatedAppIds: [],
      port: 4300,
      nodeEnv: 'test',
      corsAllowedOrigins: ['http://localhost:4200'],
      trustedProxyCidrs: [],
      errorTestEnabled: true,
      openApiEnabled: true,
    });
    expect(service.logging).toEqual({
      level: 'debug',
      nodeEnv: 'test',
      writeToFile: true,
      filePath: '/tmp/config-service.log',
    });
    expect(service.readiness).toEqual({
      timeoutMs: 2100,
    });
    expect(service.dependencies).toEqual({
      databaseUrl: 'postgres://localhost:5432/bitstockerz',
      marketDataHealthUrl: 'https://market-data.example.com/health',
    });
    expect(service.marketData).toEqual({
      staleEquityDailyMs: 172_800_000,
      staleCryptoDailyMs: 129_600_000,
      staleCryptoHourlyMs: 7_200_000,
      liveEnabled: false,
      circuitFailures: 3,
      circuitCooldownMs: 60_000,
    });
    expect(service.cache).toEqual({
      enabled: true,
      candlesTtlMs: 60_000,
      symbolsTtlMs: 60_000,
      maxEntries: 500,
    });
    expect(service.metrics).toEqual({ enabled: true });
    expect(service.backtest).toEqual({
      timeoutMs: 5_000,
      maxBars: 10_000,
      maxSeriesCells: 250_000,
      rateLimitWindowMs: 60_000,
      rateLimitMaxRequests: 10,
    });
    expect(service.trading).toEqual({
      paperStartingBalance: '100000.00',
      maxOrderNotional: '25000',
      maxPositionPct: '25',
      minCashRemaining: '0',
    });
    expect(service.jobs).toEqual({
      timeoutMs: 30000,
      schedulerEnabled: false,
      systemUserId: '00000000-0000-4000-8000-000000000001',
    });
    expect(service.auth).toEqual({
      sessionTtlSeconds: 5400,
      challengeTtlSeconds: 150,
      oauthStateTtlSeconds: 180,
      rateLimitWindowMs: 30000,
      rateLimitMaxRequests: 12,
      devEmailEnabled: true,
      legacyWebauthnEnabled: true,
      webauthnRpId: 'localhost',
      webauthnRpName: 'BitStockerz Local',
      webauthnAllowedOrigins: ['http://localhost:4200'],
      googleClientId: 'google-client-id',
      googleClientSecret: 'google-client-secret',
      googleRedirectUri: 'http://localhost:4000/api/auth/oauth/google/callback',
      appleClientId: 'apple-client-id',
      appleTeamId: 'APPLETEAM',
      appleKeyId: 'APPLEKEY',
      applePrivateKey:
        '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
      appleRedirectUri: 'http://localhost:4000/api/auth/oauth/apple/callback',
    });
  });

  it('throws when process.env contains invalid configuration', () => {
    process.env.PORT = 'abc';
    expect(() => new AppConfigService()).toThrow(/Invalid configuration/);
  });
});

describe('browser OAuth callback deployment config', () => {
  it('accepts the exact SPA callback destination for a trusted HTTPS production origin', () => {
    const config = loadAppConfig({
      NODE_ENV: 'production',
      CORS_ALLOWED_ORIGINS: 'https://web.test',
      AUTH_OAUTH_BROWSER_CALLBACK_URL: 'https://web.test/auth/oauth/callback',
      DATABASE_URL: 'mysql://localhost:3306/test',
      WEBAUTHN_ALLOWED_ORIGINS: 'https://web.test',
    });
    expect(config.auth.oauthBrowserCallbackUrl).toBe(
      'https://web.test/auth/oauth/callback',
    );
  });
  it.each([
    'http://web.test/auth/oauth/callback',
    'https://untrusted.test/auth/oauth/callback',
    'https://web.test/evil',
    'https://user:password@web.test/auth/oauth/callback',
    'https://web.test/auth/oauth/callback?next=evil',
    'https://web.test/auth/oauth/callback#evil',
  ])('rejects unsafe production callback %s', (url) => {
    expect(() =>
      loadAppConfig({
        NODE_ENV: 'production',
        CORS_ALLOWED_ORIGINS: 'https://web.test',
        AUTH_OAUTH_BROWSER_CALLBACK_URL: url,
      }),
    ).toThrow('AUTH_OAUTH_BROWSER_CALLBACK_URL');
  });
});

describe('production persistence and proxy boundaries', () => {
  const production = {
    NODE_ENV: 'production',
    DATABASE_URL: 'mysql://localhost:3306/bitstockerz',
    CORS_ALLOWED_ORIGINS: 'https://app.example.test',
    WEBAUTHN_ALLOWED_ORIGINS: 'https://app.example.test',
  };
  it.each([
    'postgres://localhost/db',
    'https://localhost/db',
    'mysql://localhost',
    'mysql:///db',
  ])('rejects unsupported production persistence %s', (DATABASE_URL) => {
    expect(() => loadAppConfig({ ...production, DATABASE_URL })).toThrow(
      /MySQL\/MariaDB host and database/,
    );
  });
  it('defaults to no trusted proxies and accepts explicit ingress CIDRs', () => {
    expect(loadAppConfig({}).server.trustedProxyCidrs).toEqual([]);
    expect(
      loadAppConfig({
        TRUSTED_PROXY_CIDRS: '127.0.0.1, 10.2.0.0/24, fd12::/64',
      }).server.trustedProxyCidrs,
    ).toEqual(['127.0.0.1', '10.2.0.0/24', 'fd12::/64']);
  });
  it.each([
    'true',
    '*',
    '0.0.0.0/0',
    '::/0',
    '0.0.0.0/33',
    '::/129',
    '10.0.0.1/',
    '10.0.0.1/8/2',
  ])('rejects ambiguous proxy trust %s', (TRUSTED_PROXY_CIDRS) => {
    expect(() => loadAppConfig({ TRUSTED_PROXY_CIDRS })).toThrow(
      /TRUSTED_PROXY_CIDRS/,
    );
  });
});

describe('native prototype network boundary', () => {
  it('allows only the exact bundled Capacitor origin in CORS, never as a WebAuthn origin', () => {
    expect(
      loadAppConfig({
        HOST: '127.0.0.1',
        CORS_ALLOWED_ORIGINS: 'capacitor://localhost',
      }).server,
    ).toMatchObject({
      host: '127.0.0.1',
      corsAllowedOrigins: ['capacitor://localhost'],
    });
    for (const value of [
      'capacitor://evil.test',
      'capacitor://localhost.evil.test',
      'capacitor://localhost/path',
      'null',
    ]) {
      expect(() => loadAppConfig({ CORS_ALLOWED_ORIGINS: value })).toThrow();
    }
    expect(() =>
      loadAppConfig({ WEBAUTHN_ALLOWED_ORIGINS: 'capacitor://localhost' }),
    ).toThrow();
    expect(() => loadAppConfig({ HOST: 'example.com' })).toThrow('HOST');
  });
});
