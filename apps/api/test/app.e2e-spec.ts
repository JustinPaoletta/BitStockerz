import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/errors/http-exception.filter';
import { AppLogger } from '../src/common/logging/app-logger';
import { configureApiPrefix } from '../src/common/http/api-prefix';
import { AuditService } from '../src/observability/audit.service';
import {
  SEED_CRYPTO_DAILY_SAMPLE,
  SEED_CRYPTO_HOURLY_SAMPLE,
  SEED_EQUITY_SAMPLE,
} from '../src/market-data/seed-candles';

function createApp(module: TestingModule): INestApplication {
  const app = module.createNestApplication();
  app.useLogger(app.get(AppLogger));
  configureApiPrefix(app);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(app.get(GlobalHttpExceptionFilter));
  return app;
}

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('GET /api returns 200', () => {
    return request(app.getHttpServer())
      .get('/api')
      .expect(200)
      .expect('Hello World!');
  });

  it('GET /api/health/live returns { status: "ok" }', () => {
    return request(app.getHttpServer())
      .get('/api/health/live')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual({ status: 'ok' });
      });
  });
});

describe('Health readiness (e2e)', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalMarketDataHealthUrl = process.env.MARKET_DATA_HEALTH_URL;
  let app: INestApplication<App>;

  async function initApp() {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture);
    await app.init();
  }

  afterEach(async () => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }

    if (originalMarketDataHealthUrl === undefined) {
      delete process.env.MARKET_DATA_HEALTH_URL;
    } else {
      process.env.MARKET_DATA_HEALTH_URL = originalMarketDataHealthUrl;
    }

    if (app) {
      await app.close();
    }
  });

  it('GET /api/health/ready returns ready when checks are not configured', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.MARKET_DATA_HEALTH_URL;

    await initApp();

    return request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(200)
      .expect((res) => {
        expect(res.body.ready).toBe(true);
        expect(res.body.status).toBe('ok');
        expect(res.body).toHaveProperty('timestamp');
        expect(res.body.checks.database.status).toBe('not_configured');
        expect(res.body.checks.marketData.status).toBe('not_configured');
      });
  });

  it('GET /api/health/ready returns 503 when database dependency is configured but down', async () => {
    process.env.DATABASE_URL = 'postgres://127.0.0.1:1/bitstockerz';
    delete process.env.MARKET_DATA_HEALTH_URL;

    await initApp();

    return request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(503)
      .expect((res) => {
        expect(res.body.ready).toBe(false);
        expect(res.body.status).toBe('degraded');
        expect(res.body.checks.database.status).toBe('down');
      });
  });

  it('starts when mysql DATABASE_URL is configured but unreachable', async () => {
    process.env.DATABASE_URL = 'mysql://127.0.0.1:1/bitstockerz';
    delete process.env.MARKET_DATA_HEALTH_URL;

    await initApp();

    await request(app.getHttpServer())
      .get('/api/health/live')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual({ status: 'ok' });
      });

    return request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(503)
      .expect((res) => {
        expect(res.body.ready).toBe(false);
        expect(res.body.status).toBe('degraded');
        expect(res.body.checks.database.status).toBe('down');
      });
  });
});

describe('Error contract (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const rfc7807Fields = [
    'type',
    'title',
    'status',
    'detail',
    'instance',
    'code',
    'requestId',
  ];

  function expectRfc7807Shape(body: Record<string, unknown>) {
    rfc7807Fields.forEach((field) => {
      expect(body).toHaveProperty(field);
    });
    expect(body.type).toMatch(/^https:\/\/bitstockerz\.dev\/errors\//);
    expect(typeof body.requestId).toBe('string');
    expect((body.requestId as string).length).toBeGreaterThan(0);
  }

  async function registerAndGetToken(): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'error-contract@example.com' })
      .expect(201);
    return response.body.access_token as string;
  }

  it('malformed request body returns 400 with VALIDATION_ERROR, fieldErrors, requestId', async () => {
    const token = await registerAndGetToken();

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send({ invalid: 'body', name: 123 })
      .expect(400)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('VALIDATION_ERROR');
        expect(res.body.requestId).toBeDefined();
        expect(Array.isArray(res.body.fieldErrors)).toBe(true);
        expect(res.body.fieldErrors.length).toBeGreaterThan(0);
        expect(res.body.instance).toBe('/api/strategies');
      });
  });

  it('unauthorized returns 401 with code UNAUTHORIZED', () => {
    return request(app.getHttpServer())
      .get('/api/error-test/unauthorized')
      .expect(401)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('UNAUTHORIZED');
      });
  });

  it('forbidden returns 403 with code FORBIDDEN', () => {
    return request(app.getHttpServer())
      .get('/api/error-test/forbidden')
      .expect(403)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('FORBIDDEN');
      });
  });

  it('unknown route returns 404 with code NOT_FOUND', () => {
    return request(app.getHttpServer())
      .get('/api/nonexistent-route')
      .expect(404)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('NOT_FOUND');
      });
  });

  it('conflict returns 409 with code CONFLICT', () => {
    return request(app.getHttpServer())
      .get('/api/error-test/conflict')
      .expect(409)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('CONFLICT');
      });
  });

  it('rate limit returns 429 with code RATE_LIMITED', () => {
    return request(app.getHttpServer())
      .get('/api/error-test/rate-limited')
      .expect(429)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('RATE_LIMITED');
      });
  });

  it('unhandled error returns 500 with INTERNAL_ERROR and no stack trace', () => {
    return request(app.getHttpServer())
      .get('/api/error-test/internal')
      .expect(500)
      .expect((res) => {
        expectRfc7807Shape(res.body as Record<string, unknown>);
        expect(res.body.code).toBe('INTERNAL_ERROR');
        expect(res.body).not.toHaveProperty('stack');
        expect(res.body.detail).not.toContain('Unhandled internal error');
        expect(res.body.detail).toBe('An unexpected error occurred.');
      });
  });

  it('all error responses have RFC 7807 base fields plus code and requestId', async () => {
    const token = await registerAndGetToken();

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send({})
      .expect(400)
      .expect((res) => {
        const body = res.body as Record<string, unknown>;
        expect(body).toHaveProperty('type');
        expect(body).toHaveProperty('title');
        expect(body).toHaveProperty('status');
        expect(body).toHaveProperty('detail');
        expect(body).toHaveProperty('instance');
        expect(body).toHaveProperty('code');
        expect(body).toHaveProperty('requestId');
        expect(body).toHaveProperty('fieldErrors');
      });
  });
});

describe('Authentication and profile (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('registers, returns profile, updates profile, and invalidates token on logout', async () => {
    const registerResponse = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'user@example.com', display_name: 'First Name' })
      .expect(201);

    expect(registerResponse.body.token_type).toBe('Bearer');
    expect(registerResponse.body.access_token).toBeDefined();
    expect(registerResponse.body.user.email).toBe('user@example.com');
    expect(registerResponse.body.user.base_currency).toBe('USD');
    expect(registerResponse.body.user.linked_auth_methods).toEqual({
      passkeys: true,
      google: false,
      apple: false,
    });

    const token = registerResponse.body.access_token as string;
    const authorizationHeader = `Bearer ${token}`;

    await request(app.getHttpServer())
      .get('/api/me')
      .set('Authorization', authorizationHeader)
      .expect(200)
      .expect((res) => {
        expect(res.body.email).toBe('user@example.com');
      });

    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', authorizationHeader)
      .expect(200)
      .expect((res) => {
        expect(res.body.email).toBe('user@example.com');
      });

    await request(app.getHttpServer())
      .patch('/api/me')
      .set('Authorization', authorizationHeader)
      .send({ display_name: 'Renamed User', base_currency: 'USD' })
      .expect(200)
      .expect((res) => {
        expect(res.body.display_name).toBe('Renamed User');
        expect(res.body.base_currency).toBe('USD');
      });

    await request(app.getHttpServer())
      .post('/api/auth/logout')
      .set('Authorization', authorizationHeader)
      .expect(201)
      .expect((res) => {
        expect(res.body.status).toBe('ok');
      });

    await request(app.getHttpServer())
      .get('/api/me')
      .set('Authorization', authorizationHeader)
      .expect(401)
      .expect((res) => {
        expect(res.body.code).toBe('UNAUTHORIZED');
      });
  });

  it('rejects unauthenticated profile requests', async () => {
    await request(app.getHttpServer())
      .get('/api/me')
      .expect(401)
      .expect((res) => {
        expect(res.body.code).toBe('UNAUTHORIZED');
      });
  });

  it('supports webauthn registration and login ceremony endpoints', async () => {
    const optionsResponse = await request(app.getHttpServer())
      .post('/api/auth/webauthn/register/options')
      .send({ email: 'passkey@example.com' })
      .expect(201);

    expect(optionsResponse.body.challenge_id).toBeDefined();
    expect(optionsResponse.body.challenge).toBeDefined();
    expect(optionsResponse.body.rp_id).toBeDefined();

    const registerVerifyResponse = await request(app.getHttpServer())
      .post('/api/auth/webauthn/register/verify')
      .send({
        email: 'passkey@example.com',
        challenge_id: optionsResponse.body.challenge_id,
        challenge: optionsResponse.body.challenge,
        credential_id: 'credential-passkey-1',
        public_key: 'public-key-value',
        sign_count: 1,
        transports: ['internal'],
      })
      .expect(201);

    expect(registerVerifyResponse.body.token_type).toBe('Bearer');
    expect(registerVerifyResponse.body.user.email).toBe('passkey@example.com');

    const loginOptionsResponse = await request(app.getHttpServer())
      .post('/api/auth/webauthn/login/options')
      .send({ email: 'passkey@example.com' })
      .expect(201);

    expect(loginOptionsResponse.body.allow_credentials).toEqual([
      'credential-passkey-1',
    ]);

    const loginVerifyResponse = await request(app.getHttpServer())
      .post('/api/auth/webauthn/login/verify')
      .send({
        email: 'passkey@example.com',
        challenge_id: loginOptionsResponse.body.challenge_id,
        challenge: loginOptionsResponse.body.challenge,
        credential_id: 'credential-passkey-1',
        sign_count: 2,
      })
      .expect(201);

    expect(loginVerifyResponse.body.token_type).toBe('Bearer');
    expect(loginVerifyResponse.body.user.email).toBe('passkey@example.com');
  });

  it('supports oauth start/callback and account linking', async () => {
    const googleStart = await request(app.getHttpServer())
      .get('/api/auth/oauth/google/start')
      .expect(200);

    expect(googleStart.body.state).toBeDefined();
    expect(googleStart.body.provider).toBe('google');

    const googleCallback = await request(app.getHttpServer())
      .get('/api/auth/oauth/google/callback')
      .query({
        state: googleStart.body.state,
        code: 'google-code-1',
        email: 'oauth-user@example.com',
        sub: 'google-subject-1',
      })
      .expect(200);

    expect(googleCallback.body.user.email).toBe('oauth-user@example.com');
    expect(googleCallback.body.user.linked_auth_methods.google).toBe(true);

    const googleStart2 = await request(app.getHttpServer())
      .get('/api/auth/oauth/google/start')
      .expect(200);

    const googleCallback2 = await request(app.getHttpServer())
      .get('/api/auth/oauth/google/callback')
      .query({
        state: googleStart2.body.state,
        code: 'google-code-2',
        email: 'different@example.com',
        sub: 'google-subject-1',
      })
      .expect(200);

    expect(googleCallback2.body.user.id).toBe(googleCallback.body.user.id);

    const appleStart = await request(app.getHttpServer())
      .get('/api/auth/oauth/apple/start')
      .expect(200);

    const appleCallback = await request(app.getHttpServer())
      .get('/api/auth/oauth/apple/callback')
      .query({
        state: appleStart.body.state,
        code: 'apple-code-1',
        sub: 'apple-subject-1',
      })
      .expect(200);

    expect(appleCallback.body.user.linked_auth_methods.apple).toBe(true);
  });
});

describe('Auth limits and TTL (e2e)', () => {
  const originalAuthRateLimitMaxRequests =
    process.env.AUTH_RATE_LIMIT_MAX_REQUESTS;
  const originalAuthRateLimitWindowMs = process.env.AUTH_RATE_LIMIT_WINDOW_MS;
  const originalAuthSessionTtlSeconds = process.env.AUTH_SESSION_TTL_SECONDS;
  let app: INestApplication<App>;

  async function initApp() {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture);
    await app.init();
  }

  afterEach(async () => {
    if (originalAuthRateLimitMaxRequests === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX_REQUESTS;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX_REQUESTS =
        originalAuthRateLimitMaxRequests;
    }

    if (originalAuthRateLimitWindowMs === undefined) {
      delete process.env.AUTH_RATE_LIMIT_WINDOW_MS;
    } else {
      process.env.AUTH_RATE_LIMIT_WINDOW_MS = originalAuthRateLimitWindowMs;
    }

    if (originalAuthSessionTtlSeconds === undefined) {
      delete process.env.AUTH_SESSION_TTL_SECONDS;
    } else {
      process.env.AUTH_SESSION_TTL_SECONDS = originalAuthSessionTtlSeconds;
    }

    if (app) {
      await app.close();
    }
  });

  it('rate-limits oauth initiation endpoints', async () => {
    process.env.AUTH_RATE_LIMIT_MAX_REQUESTS = '1';
    process.env.AUTH_RATE_LIMIT_WINDOW_MS = '60000';
    await initApp();

    await request(app.getHttpServer())
      .get('/api/auth/oauth/google/start')
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/auth/oauth/google/start')
      .expect(429)
      .expect((res) => {
        expect(res.body.code).toBe('RATE_LIMITED');
      });
  });

  it('expires sessions using AUTH_SESSION_TTL_SECONDS', async () => {
    process.env.AUTH_SESSION_TTL_SECONDS = '1';
    await initApp();

    const registerResponse = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'ttl@example.com' })
      .expect(201);

    const token = registerResponse.body.access_token as string;
    await new Promise((resolve) => setTimeout(resolve, 1100));

    await request(app.getHttpServer())
      .get('/api/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(401)
      .expect((res) => {
        expect(res.body.code).toBe('UNAUTHORIZED');
      });
  });
});

describe('Strategy persistence and versioning (e2e)', () => {
  let app: INestApplication<App>;
  let audit: AuditService;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
    audit = app.get(AuditService);
  });

  afterEach(async () => {
    await app.close();
  });

  async function registerAndGetToken(email: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email })
      .expect(201);
    return response.body.access_token as string;
  }

  function strategyBody(overrides: Record<string, unknown> = {}) {
    return {
      name: 'SMA Cross Long',
      description: 'Fast/slow SMA cross',
      asset_type: 'EQUITY',
      timeframe: '1d',
      definition: {
        indicators: [
          {
            id: 'sma_fast',
            type: 'SMA',
            params: { period: 10 },
            source: 'close',
          },
          {
            id: 'sma_slow',
            type: 'EMA',
            params: { period: 30 },
            source: 'close',
          },
        ],
        entry: {
          logic: 'AND',
          conditions: [
            {
              left: { indicator: 'sma_fast' },
              op: 'crosses_above',
              right: { indicator: 'sma_slow' },
            },
          ],
        },
        exit: {
          logic: 'AND',
          conditions: [
            {
              left: { indicator: 'sma_fast' },
              op: 'crosses_below',
              right: { indicator: 'sma_slow' },
            },
          ],
        },
        risk: {
          stop_loss: { type: 'percent', value: 2 },
          take_profit: { type: 'percent', value: 500 },
        },
      },
      ...overrides,
    };
  }

  it('returns the exact public indicator catalog without authentication', async () => {
    await request(app.getHttpServer())
      .get('/api/strategies/indicators')
      .expect(200)
      .expect((res) => {
        expect(
          res.body.indicators.map((entry: { key: string }) => entry.key),
        ).toEqual(['SMA', 'EMA', 'RSI']);
        expect(res.body.indicators).toEqual([
          expect.objectContaining({
            key: 'SMA',
            params: [
              {
                name: 'period',
                type: 'integer',
                min: 2,
                max: 200,
                default: 20,
              },
            ],
            sources: ['open', 'high', 'low', 'close'],
            default_source: 'close',
          }),
          expect.objectContaining({
            key: 'EMA',
            params: [
              {
                name: 'period',
                type: 'integer',
                min: 2,
                max: 200,
                default: 20,
              },
            ],
          }),
          expect.objectContaining({
            key: 'RSI',
            params: [
              {
                name: 'period',
                type: 'integer',
                min: 2,
                max: 100,
                default: 14,
              },
            ],
            sources: ['close'],
          }),
        ]);
      });
  });

  it('creates version one, audits it, and reads it back for the owner', async () => {
    const token = await registerAndGetToken('strategist@example.com');
    const authorization = `Bearer ${token}`;

    const createResponse = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: '  SMA Cross Long  ' }))
      .expect(201);

    expect(createResponse.body).toMatchObject({
      name: 'SMA Cross Long',
      description: 'Fast/slow SMA cross',
      asset_type: 'EQUITY',
      symbol_scope: 'SINGLE',
      timeframe: '1d',
      is_active: true,
      version_number: 1,
      definition: strategyBody().definition,
      summary:
        'Buy when SMA(10) crosses above EMA(30). ' +
        'Exit when SMA(10) crosses below EMA(30). ' +
        'Stop loss 2%. Take profit 500%.',
    });
    expect(createResponse.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(
      new Date(createResponse.body.created_at as string).toISOString(),
    ).toBe(createResponse.body.created_at);

    await request(app.getHttpServer())
      .get(`/api/strategies/${createResponse.body.id as string}`)
      .set('Authorization', authorization)
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual(createResponse.body);
      });

    expect(audit.getInMemoryEventsForTests()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'strategy.created',
          payload: {
            strategy_id: createResponse.body.id,
            name: 'SMA Cross Long',
          },
        }),
      ]),
    );
  });

  it('enforces normalized name uniqueness per user and hides cross-user ids', async () => {
    const ownerToken = await registerAndGetToken('owner@example.com');
    const otherToken = await registerAndGetToken('other@example.com');

    const createResponse = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(strategyBody({ name: 'Café Momentum' }))
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send(strategyBody({ name: ' cafe momentum ' }))
      .expect(409)
      .expect((res) => {
        expect(res.body.code).toBe('CONFLICT');
      });

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', `Bearer ${otherToken}`)
      .send(strategyBody({ name: 'CAFE MOMENTUM' }))
      .expect(201);

    await request(app.getHttpServer())
      .get(`/api/strategies/${createResponse.body.id as string}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_NOT_FOUND');
      });
  });

  it('matches MySQL Unicode name-conflict behavior in seed mode', async () => {
    const token = await registerAndGetToken('unicode-owner@example.com');
    const authorization = `Bearer ${token}`;

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'Straße Momentum' }))
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'Strasse Momentum' }))
      .expect(409)
      .expect((res) => {
        expect(res.body.code).toBe('CONFLICT');
      });
  });

  it('supports owner-scoped list, update history, and soft delete', async () => {
    const token = await registerAndGetToken('crud-owner@example.com');
    const authorization = `Bearer ${token}`;
    const first = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'First CRUD strategy' }))
      .expect(201);
    const second = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'Second CRUD strategy' }))
      .expect(201);

    await new Promise((resolve) => setTimeout(resolve, 2));
    const metadataUpdate = await request(app.getHttpServer())
      .put(`/api/strategies/${first.body.id as string}`)
      .set('Authorization', authorization)
      .send({
        name: '  Renamed CRUD strategy  ',
        description: null,
        asset_type: 'CRYPTO',
        timeframe: '1h',
      })
      .expect(200);
    expect(metadataUpdate.body).toMatchObject({
      name: 'Renamed CRUD strategy',
      description: null,
      asset_type: 'CRYPTO',
      timeframe: '1h',
      version_number: 1,
    });

    await request(app.getHttpServer())
      .get('/api/strategies?limit=1&offset=0')
      .set('Authorization', authorization)
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          limit: 1,
          offset: 0,
          has_more: true,
          items: [expect.objectContaining({ id: first.body.id })],
        });
        expect(Object.keys(res.body.items[0]).sort()).toEqual(
          [
            'asset_type',
            'created_at',
            'id',
            'is_active',
            'name',
            'timeframe',
            'updated_at',
            'version_number',
          ].sort(),
        );
      });

    const nextDefinition = structuredClone(strategyBody().definition) as {
      indicators: Array<{ params: { period: number } }>;
    };
    nextDefinition.indicators[0].params.period = 11;
    const versionTwo = await request(app.getHttpServer())
      .put(`/api/strategies/${first.body.id as string}`)
      .set('Authorization', authorization)
      .send({ definition: nextDefinition })
      .expect(200);
    expect(versionTwo.body).toMatchObject({
      version_number: 2,
      definition: nextDefinition,
      summary: expect.stringContaining('SMA(11)'),
    });

    const versionThree = await request(app.getHttpServer())
      .put(`/api/strategies/${first.body.id as string}`)
      .set('Authorization', authorization)
      .send({ definition: nextDefinition })
      .expect(200);
    expect(versionThree.body.version_number).toBe(3);

    await request(app.getHttpServer())
      .get(`/api/strategies/${first.body.id as string}?version=1`)
      .set('Authorization', authorization)
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          name: 'Renamed CRUD strategy',
          version_number: 1,
          definition: strategyBody().definition,
          is_latest: false,
          version_created_at: expect.any(String),
        });
      });
    await request(app.getHttpServer())
      .get(`/api/strategies/${first.body.id as string}?version=99`)
      .set('Authorization', authorization)
      .expect(404)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_VERSION_NOT_FOUND');
      });

    await request(app.getHttpServer())
      .delete(`/api/strategies/${second.body.id as string}`)
      .set('Authorization', authorization)
      .expect(204)
      .expect('');
    await request(app.getHttpServer())
      .get(`/api/strategies/${second.body.id as string}`)
      .set('Authorization', authorization)
      .expect(404)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_NOT_FOUND');
      });
    await request(app.getHttpServer())
      .delete(`/api/strategies/${second.body.id as string}`)
      .set('Authorization', authorization)
      .expect(404);
    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'Second CRUD strategy' }))
      .expect(409);

    expect(audit.getInMemoryEventsForTests()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: 'strategy.updated',
          payload: expect.objectContaining({
            strategy_id: first.body.id,
            version_number: 3,
          }),
        }),
        expect.objectContaining({
          eventType: 'strategy.deleted',
          payload: {
            strategy_id: second.body.id,
            name: 'Second CRUD strategy',
          },
        }),
      ]),
    );
  });

  it('dry-runs inline and persisted validation without side effects', async () => {
    const ownerToken = await registerAndGetToken('validate-owner@example.com');
    const otherToken = await registerAndGetToken('validate-other@example.com');
    const authorization = `Bearer ${ownerToken}`;
    const created = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'Validation target' }))
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/strategies/validate')
      .set('Authorization', authorization)
      .send({ definition: strategyBody().definition })
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual({
          is_valid: true,
          errors: [],
          summary:
            'Buy when SMA(10) crosses above EMA(30). ' +
            'Exit when SMA(10) crosses below EMA(30). ' +
            'Stop loss 2%. Take profit 500%.',
        });
      });

    const invalidDefinition = structuredClone(strategyBody().definition) as {
      entry: { conditions: Array<{ op: string }> };
    };
    invalidDefinition.entry.conditions[0].op = 'unknown';
    await request(app.getHttpServer())
      .post('/api/strategies/validate')
      .set('Authorization', authorization)
      .send({ definition: invalidDefinition })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          is_valid: false,
          errors: [
            expect.objectContaining({
              path: 'entry.conditions[0].op',
              code: 'UNKNOWN_OPERATOR',
            }),
          ],
          summary: null,
        });
      });

    await request(app.getHttpServer())
      .post('/api/strategies/validate')
      .set('Authorization', authorization)
      .send({ strategy_id: created.body.id })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          is_valid: true,
          errors: [],
          summary: expect.any(String),
        });
      });
    await request(app.getHttpServer())
      .post('/api/strategies/validate')
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ strategy_id: created.body.id })
      .expect(404)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_NOT_FOUND');
      });

    for (const body of [
      {},
      { definition: strategyBody().definition, strategy_id: created.body.id },
    ]) {
      await request(app.getHttpServer())
        .post('/api/strategies/validate')
        .set('Authorization', authorization)
        .send(body)
        .expect(400)
        .expect((res) => {
          expect(res.body.code).toBe('STRATEGY_VALIDATION_ERROR');
        });
    }

    await request(app.getHttpServer())
      .get('/api/strategies')
      .set('Authorization', authorization)
      .expect(200)
      .expect((res) => {
        expect(res.body.items).toHaveLength(1);
      });
    expect(
      audit
        .getInMemoryEventsForTests()
        .filter((event) => event.eventType.startsWith('strategy.')),
    ).toHaveLength(1);
  });

  it('returns stable errors for invalid CRUD requests and query bounds', async () => {
    const token = await registerAndGetToken('crud-errors@example.com');
    const authorization = `Bearer ${token}`;
    const first = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'CRUD errors one' }))
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 'CRUD errors two' }))
      .expect(201);

    await request(app.getHttpServer())
      .put(`/api/strategies/${first.body.id as string}`)
      .set('Authorization', authorization)
      .send({})
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });
    await request(app.getHttpServer())
      .put(`/api/strategies/${first.body.id as string}`)
      .set('Authorization', authorization)
      .send({ name: 'crud errors two' })
      .expect(409)
      .expect((res) => {
        expect(res.body.code).toBe('CONFLICT');
      });
    await request(app.getHttpServer())
      .put(`/api/strategies/${first.body.id as string}`)
      .set('Authorization', authorization)
      .send({ definition: [] })
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_VALIDATION_ERROR');
      });
    await request(app.getHttpServer())
      .get('/api/strategies?limit=101&offset=-1')
      .set('Authorization', authorization)
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });
    await request(app.getHttpServer())
      .get(`/api/strategies/${first.body.id as string}?version=0`)
      .set('Authorization', authorization)
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });
  });

  it('returns RFC 7807 validation errors for invalid strategy contracts', async () => {
    const token = await registerAndGetToken('validation@example.com');
    const authorization = `Bearer ${token}`;

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ timeframe: '1h' }))
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(
        strategyBody({
          name: 'Invalid OR',
          definition: {
            ...(strategyBody().definition as Record<string, unknown>),
            entry: {
              logic: 'OR',
              conditions: [
                {
                  left: { price: 'close' },
                  op: 'gt',
                  right: { literal: 1 },
                },
              ],
            },
          },
        }),
      )
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_VALIDATION_ERROR');
        expect(res.body.fieldErrors).toEqual(
          expect.arrayContaining([
            {
              field: 'definition.entry.logic',
              reason: 'OR_NOT_SUPPORTED: logic must be AND.',
            },
          ]),
        );
      });

    const excessiveTakeProfit = structuredClone(strategyBody().definition) as {
      risk: { take_profit: { value: number } };
    };
    excessiveTakeProfit.risk.take_profit.value = 500.01;
    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(
        strategyBody({
          name: 'Excessive take profit',
          definition: excessiveTakeProfit,
        }),
      )
      .expect(400)
      .expect((res) => {
        expect(res.body.fieldErrors).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              field: 'definition.risk.take_profit.value',
              reason: expect.stringContaining('RISK_VALUE_OUT_OF_RANGE'),
            }),
          ]),
        );
      });

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ definition: [] }))
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_VALIDATION_ERROR');
        expect(res.body.fieldErrors).toEqual([
          {
            field: 'definition',
            reason: 'INVALID_DEFINITION: Definition must be a non-null object.',
          },
        ]);
      });

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send({ ...strategyBody(), definition: null })
      .expect(400)
      .expect((res) => {
        expect(res.body.fieldErrors).toEqual([
          expect.objectContaining({
            field: 'definition',
            reason: expect.stringContaining('INVALID_DEFINITION'),
          }),
        ]);
      });

    const missingDefinition = strategyBody() as Record<string, unknown>;
    delete missingDefinition.definition;
    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(missingDefinition)
      .expect(400)
      .expect((res) => {
        expect(res.body.fieldErrors).toEqual([
          expect.objectContaining({
            field: 'definition',
            reason: expect.stringContaining('INVALID_DEFINITION'),
          }),
        ]);
      });

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send({ ...strategyBody(), unexpected: true })
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });

    await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send(strategyBody({ name: 123, description: 456 }))
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });

    await request(app.getHttpServer())
      .get('/api/strategies/not-a-uuid')
      .set('Authorization', authorization)
      .expect(400)
      .expect((res) => {
        expect(res.body.code).toBe('VALIDATION_ERROR');
      });
  });

  it('requires authentication for strategy reads and writes', async () => {
    const strategyId = crypto.randomUUID();

    await request(app.getHttpServer())
      .post('/api/strategies')
      .send(strategyBody())
      .expect(401)
      .expect((res) => {
        expect(res.body.code).toBe('UNAUTHORIZED');
      });

    await request(app.getHttpServer())
      .get(`/api/strategies/${strategyId}`)
      .expect(401)
      .expect((res) => {
        expect(res.body.code).toBe('UNAUTHORIZED');
      });

    await request(app.getHttpServer()).get('/api/strategies').expect(401);
    await request(app.getHttpServer())
      .post('/api/strategies/validate')
      .send({ definition: strategyBody().definition })
      .expect(401);
    await request(app.getHttpServer())
      .put(`/api/strategies/${strategyId}`)
      .send({ description: 'blocked' })
      .expect(401);
    await request(app.getHttpServer())
      .delete(`/api/strategies/${strategyId}`)
      .expect(401);
  });
});

describe('Market data symbols (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('GET /api/symbols/:symbol returns a canonical symbol', () => {
    return request(app.getHttpServer())
      .get('/api/symbols/aapl')
      .expect(200)
      .expect((res) => {
        const body = res.body as Record<string, unknown>;
        expect(body).toMatchObject({
          symbol: 'AAPL',
          name: 'Apple Inc.',
          asset_type: 'EQUITY',
          exchange: 'NASDAQ',
          currency: 'USD',
          is_active: true,
        });
      });
  });

  it('GET /api/symbols/search supports typeahead filters', () => {
    return request(app.getHttpServer())
      .get('/api/symbols/search')
      .query({ q: 'usd', asset_type: 'CRYPTO', limit: 1 })
      .expect(200)
      .expect((res) => {
        const body = res.body as Array<Record<string, unknown>>;
        expect(body).toHaveLength(1);
        expect(body[0]).toMatchObject({
          symbol: 'BTC-USD',
          asset_type: 'CRYPTO',
          base_asset: 'BTC',
          quote_asset: 'USD',
        });
      });
  });

  it('GET /api/symbols/:symbol returns RFC 7807 NOT_FOUND for unknown symbols', () => {
    return request(app.getHttpServer())
      .get('/api/symbols/NOPE')
      .expect(404)
      .expect((res) => {
        const body = res.body as Record<string, unknown>;
        expect(body.code).toBe('NOT_FOUND');
      });
  });
});

describe('Market data candles (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function expectProblem(
    body: Record<string, unknown>,
    status: number,
    code: string,
  ): void {
    expect(body).toMatchObject({ status, code });
    expect(body.type).toMatch(/^https:\/\/bitstockerz\.dev\/errors\//);
    expect(typeof body.title).toBe('string');
    expect(typeof body.detail).toBe('string');
    expect(typeof body.instance).toBe('string');
    expect(typeof body.requestId).toBe('string');
  }

  function expectValidationProblem(body: Record<string, unknown>): void {
    expectProblem(body, 400, 'VALIDATION_ERROR');
    expect(Array.isArray(body.fieldErrors)).toBe(true);
    expect((body.fieldErrors as unknown[]).length).toBeGreaterThan(0);
  }

  function expectNumericCandleValues(candle: Record<string, unknown>): void {
    for (const field of ['open', 'high', 'low', 'close', 'volume']) {
      expect(typeof candle[field]).toBe('number');
    }
  }

  it('GET equities/candles returns the seeded daily shape in default ascending order', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/equities/candles')
      .query({
        symbol: ' aapl ',
        start: SEED_EQUITY_SAMPLE.start,
        end: SEED_EQUITY_SAMPLE.end,
      })
      .expect(200)
      .expect((res) => {
        const body = res.body as Array<Record<string, unknown>>;
        expect(body).toHaveLength(5);
        expect(body.map((candle) => candle.date)).toEqual(
          SEED_EQUITY_SAMPLE.dates,
        );
        expect(body[0].date).toBe(SEED_EQUITY_SAMPLE.dates[0]);
        expect(Object.keys(body[0]).sort()).toEqual([
          'close',
          'date',
          'high',
          'low',
          'open',
          'volume',
        ]);
        expectNumericCandleValues(body[0]);
      });
  });

  it('GET equities/candles applies descending order and limit', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/equities/candles')
      .query({
        symbol: 'AAPL',
        start: SEED_EQUITY_SAMPLE.start,
        end: SEED_EQUITY_SAMPLE.end,
        order: 'desc',
        limit: 2,
      })
      .expect(200)
      .expect((res) => {
        const body = res.body as Array<Record<string, unknown>>;
        const dates = SEED_EQUITY_SAMPLE.dates;
        expect(body.map((candle) => candle.date)).toEqual([
          dates[dates.length - 1],
          dates[dates.length - 2],
        ]);
      });
  });

  it('GET crypto/candles returns seeded daily candles with date fields', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/crypto/candles')
      .query({
        symbol: 'btc-usd',
        interval: '1d',
        start: SEED_CRYPTO_DAILY_SAMPLE.start,
        end: SEED_CRYPTO_DAILY_SAMPLE.end,
      })
      .expect(200)
      .expect((res) => {
        const body = res.body as Array<Record<string, unknown>>;
        expect(body).toHaveLength(3);
        expect(body.map((candle) => candle.date)).toEqual(
          SEED_CRYPTO_DAILY_SAMPLE.dates,
        );
        expect(body[0].date).toBe(SEED_CRYPTO_DAILY_SAMPLE.dates[0]);
        expectNumericCandleValues(body[0]);
        expect(body[0]).not.toHaveProperty('timestamp');
      });
  });

  it('GET crypto/candles returns seeded hourly candles with UTC timestamps', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/crypto/candles')
      .query({
        symbol: 'BTC-USD',
        interval: '1h',
        start: SEED_CRYPTO_HOURLY_SAMPLE.start,
        end: SEED_CRYPTO_HOURLY_SAMPLE.end,
      })
      .expect(200)
      .expect((res) => {
        const body = res.body as Array<Record<string, unknown>>;
        expect(body).toHaveLength(3);
        expect(body.map((candle) => candle.timestamp)).toEqual(
          SEED_CRYPTO_HOURLY_SAMPLE.timestamps,
        );
        expect(body[0].timestamp).toBe(SEED_CRYPTO_HOURLY_SAMPLE.timestamps[0]);
        expectNumericCandleValues(body[0]);
        expect(body[0]).not.toHaveProperty('date');
      });
  });

  it('returns an empty array when a valid range has no bars', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/equities/candles')
      .query({ symbol: 'AAPL', start: '2025-01-01', end: '2025-01-31' })
      .expect(200)
      .expect([]);
  });

  it('returns RFC 7807 NOT_FOUND for an unknown symbol', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/crypto/candles')
      .query({
        symbol: 'NOPE-USD',
        interval: '1d',
        start: '2026-01-01',
        end: '2026-01-03',
      })
      .expect(404)
      .expect((res) => {
        expectProblem(res.body as Record<string, unknown>, 404, 'NOT_FOUND');
      });
  });

  it('returns VALIDATION_ERROR when a crypto symbol is sent to the equity endpoint', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/equities/candles')
      .query({
        symbol: 'BTC-USD',
        start: '2026-01-05',
        end: '2026-01-09',
      })
      .expect(400)
      .expect((res) => {
        expectValidationProblem(res.body as Record<string, unknown>);
      });
  });

  it('returns VALIDATION_ERROR when an equity symbol is sent to the crypto endpoint', () => {
    return request(app.getHttpServer())
      .get('/api/market-data/crypto/candles')
      .query({
        symbol: 'AAPL',
        interval: '1d',
        start: '2026-01-01',
        end: '2026-01-03',
      })
      .expect(400)
      .expect((res) => {
        expectValidationProblem(res.body as Record<string, unknown>);
      });
  });

  it.each([
    {
      name: 'missing crypto interval',
      path: '/api/market-data/crypto/candles',
      query: {
        symbol: 'BTC-USD',
        start: '2026-01-01',
        end: '2026-01-03',
      },
    },
    {
      name: 'reversed equity range',
      path: '/api/market-data/equities/candles',
      query: {
        symbol: 'AAPL',
        start: '2026-02-01',
        end: '2026-01-01',
      },
    },
    {
      name: 'equity datetime instead of date',
      path: '/api/market-data/equities/candles',
      query: {
        symbol: 'AAPL',
        start: '2026-01-05T00:00:00.000Z',
        end: '2026-01-09',
      },
    },
    {
      name: 'daily crypto datetime instead of date',
      path: '/api/market-data/crypto/candles',
      query: {
        symbol: 'BTC-USD',
        interval: '1d',
        start: '2026-01-01T00:00:00.000Z',
        end: '2026-01-03',
      },
    },
    {
      name: 'hourly crypto date without time',
      path: '/api/market-data/crypto/candles',
      query: {
        symbol: 'BTC-USD',
        interval: '1h',
        start: '2026-01-15',
        end: '2026-01-15T02:00:00.000Z',
      },
    },
    {
      name: 'hourly crypto datetime without timezone',
      path: '/api/market-data/crypto/candles',
      query: {
        symbol: 'BTC-USD',
        interval: '1h',
        start: '2026-01-15T00:00:00',
        end: '2026-01-15T02:00:00.000Z',
      },
    },
    {
      name: 'limit below minimum',
      path: '/api/market-data/equities/candles',
      query: {
        symbol: 'AAPL',
        start: '2026-01-05',
        end: '2026-01-09',
        limit: 0,
      },
    },
    {
      name: 'limit above maximum',
      path: '/api/market-data/equities/candles',
      query: {
        symbol: 'AAPL',
        start: '2026-01-05',
        end: '2026-01-09',
        limit: 5001,
      },
    },
    {
      name: 'invalid order',
      path: '/api/market-data/equities/candles',
      query: {
        symbol: 'AAPL',
        start: '2026-01-05',
        end: '2026-01-09',
        order: 'sideways',
      },
    },
  ])('returns a query validation problem for $name', ({ path, query }) => {
    return request(app.getHttpServer())
      .get(path)
      .query(query)
      .expect(400)
      .expect((res) => {
        expectValidationProblem(res.body as Record<string, unknown>);
      });
  });
});

describe('Jobs and ingestion (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  async function registerAndGetToken(): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: 'ingestion@example.com', display_name: 'Ingestion User' })
      .expect(201);

    return response.body.access_token as string;
  }

  it('runs equity ingestion and returns a completed job', async () => {
    const token = await registerAndGetToken();

    await request(app.getHttpServer())
      .post('/api/market-data/ingestion/equity')
      .set('Authorization', `Bearer ${token}`)
      .send({ symbol: 'AAPL' })
      .expect(201)
      .expect((res) => {
        const body = res.body as Record<string, unknown>;
        expect(body.job_type).toBe('equity_daily_import');
        expect(body.status).toBe('completed');
        expect(body.payload).toMatchObject({
          symbol: 'AAPL',
          imported_equity_bars: 40,
        });
        expect(body.payload).toHaveProperty('sanity');
        expect(
          (body.payload as { sanity: { checked: number } }).sanity.checked,
        ).toBeGreaterThan(0);
      });
  });

  it('runs crypto ingestion for daily and hourly intervals', async () => {
    const token = await registerAndGetToken();

    await request(app.getHttpServer())
      .post('/api/market-data/ingestion/crypto')
      .set('Authorization', `Bearer ${token}`)
      .send({ symbol: 'BTC-USD', intervals: ['1d', '1h'] })
      .expect(201)
      .expect((res) => {
        const body = res.body as Record<string, unknown>;
        expect(body.job_type).toBe('crypto_import');
        expect(body.status).toBe('completed');
        expect(body.payload).toMatchObject({
          symbol: 'BTC-USD',
          imported_crypto_daily_bars: 30,
          imported_crypto_hourly_bars: 48,
        });
      });
  });

  it('GET /api/jobs/:id returns the job for the authenticated owner', async () => {
    const token = await registerAndGetToken();

    const createResponse = await request(app.getHttpServer())
      .post('/api/jobs')
      .set('Authorization', `Bearer ${token}`)
      .send({ job_type: 'equity_daily_import' })
      .expect(201);

    const jobId = createResponse.body.id as string;

    await request(app.getHttpServer())
      .get(`/api/jobs/${jobId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.id).toBe(jobId);
        expect(res.body.status).toBe('completed');
      });
  });

  it('rejects unauthenticated job requests', async () => {
    await request(app.getHttpServer())
      .post('/api/jobs')
      .send({ job_type: 'equity_daily_import' })
      .expect(401)
      .expect((res) => {
        expect(res.body.code).toBe('UNAUTHORIZED');
      });
  });
});

describe('Market data health and metrics (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('GET /api/market-data/health returns seed-mode health snapshot', async () => {
    await request(app.getHttpServer())
      .get('/api/market-data/health')
      .expect(200)
      .expect((res) => {
        expect(res.body.source).toBe('seed');
        expect(['ok', 'degraded', 'unhealthy']).toContain(res.body.status);
        expect(Array.isArray(res.body.series)).toBe(true);
        expect(res.body.series).toHaveLength(3);
        expect(res.body.sanity).toMatchObject({
          checked: expect.any(Number),
          invalid: expect.any(Number),
          issues: expect.any(Array),
        });
      });
  });

  it('GET /api/metrics returns a JSON summary snapshot', async () => {
    await request(app.getHttpServer()).get('/api/health/live').expect(200);

    await request(app.getHttpServer())
      .get('/api/metrics')
      .expect(200)
      .expect((res) => {
        expect(res.body).toHaveProperty('http');
        expect(res.body).toHaveProperty('jobs');
        expect(res.body).toHaveProperty('errors_by_domain');
        expect(res.body.http.request_count).toBeGreaterThanOrEqual(1);
      });
  });
});

describe('Backtest execution APIs (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  async function register(email: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email })
      .expect(201);
    return response.body.access_token as string;
  }

  function definition() {
    return {
      indicators: [
        {
          id: 'fast',
          type: 'SMA',
          params: { period: 2 },
          source: 'close',
        },
      ],
      entry: {
        logic: 'AND',
        conditions: [
          {
            left: { price: 'close' },
            op: 'gt',
            right: { literal: 0 },
          },
        ],
      },
      exit: {
        logic: 'AND',
        conditions: [
          {
            left: { price: 'close' },
            op: 'lt',
            right: { literal: 0 },
          },
        ],
      },
      risk: {
        stop_loss: { type: 'percent', value: 2 },
        take_profit: { type: 'percent', value: 500 },
      },
    };
  }

  it('runs synchronously and serves owner-scoped summaries and paginated details', async () => {
    const owner = await register('backtest-owner@example.com');
    const other = await register('backtest-other@example.com');
    const authorization = `Bearer ${owner}`;
    const strategy = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send({
        name: 'Backtest E2E',
        asset_type: 'EQUITY',
        timeframe: '1d',
        definition: definition(),
      })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post('/api/backtests')
      .set('Authorization', authorization)
      .send({
        strategy_id: strategy.body.id,
        symbol: 'aapl',
        timeframe: '1d',
        start_date: SEED_EQUITY_SAMPLE.start,
        end_date: SEED_EQUITY_SAMPLE.end,
      });
    if (created.status !== 200) {
      throw new Error(JSON.stringify(created.body));
    }

    expect(created.body).toMatchObject({
      run: {
        strategy_id: strategy.body.id,
        symbol: 'AAPL',
        timeframe: '1d',
        initial_equity: '10000.00',
        status: 'completed',
        job_id: expect.any(String),
        diagnostics: {
          bars_processed: 5,
          duration_ms: expect.any(Number),
          indicators_computed: 1,
          signals_fired: expect.any(Number),
        },
      },
      results: {
        final_equity: expect.any(String),
        num_trades: expect.any(Number),
      },
    });
    const runId = created.body.run.id as string;

    await request(app.getHttpServer())
      .get('/api/backtests?symbol=AAPL&status=completed&limit=1&offset=0')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body).toMatchObject({
          limit: 1,
          offset: 0,
          has_more: false,
          items: [
            {
              id: runId,
              strategy_name: 'Backtest E2E',
              symbol: 'AAPL',
              status: 'completed',
              total_return_pct: expect.any(String),
            },
          ],
        });
        expect(response.body.items[0].trades).toBeUndefined();
        expect(response.body.items[0].equity_curve).toBeUndefined();
      });

    await request(app.getHttpServer())
      .get(`/api/backtests/${runId}?trades_limit=1&trades_offset=0`)
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body.run.id).toBe(runId);
        expect(response.body.trades.length).toBeLessThanOrEqual(1);
        expect(response.body.trades_page).toEqual({
          limit: 1,
          offset: 0,
          has_more: false,
        });
        expect(response.body.equity_curve).toHaveLength(5);
      });

    await request(app.getHttpServer())
      .get(`/api/backtests/${runId}`)
      .set('Authorization', `Bearer ${other}`)
      .expect(404)
      .expect((response) => {
        expect(response.body.code).toBe('BACKTEST_NOT_FOUND');
      });
  });

  it('rejects bad requests before a run is created and protects every route', async () => {
    const token = await register('backtest-errors@example.com');
    const authorization = `Bearer ${token}`;
    await request(app.getHttpServer()).get('/api/backtests').expect(401);
    await request(app.getHttpServer())
      .post('/api/backtests')
      .send({})
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/backtests')
      .set('Authorization', authorization)
      .send({
        strategy_id: crypto.randomUUID(),
        symbol: 'AAPL',
        timeframe: '1d',
        start_date: SEED_EQUITY_SAMPLE.end,
        end_date: SEED_EQUITY_SAMPLE.start,
      })
      .expect(400)
      .expect((response) => {
        expect(response.body.code).toBe('VALIDATION_ERROR');
      });
    await request(app.getHttpServer())
      .get('/api/backtests')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body.items).toEqual([]);
      });
  });
});

describe('Backtest execution limits (e2e)', () => {
  const originalMaxBars = process.env.BACKTEST_MAX_BARS;
  const originalRateMax = process.env.BACKTEST_RATE_LIMIT_MAX_REQUESTS;
  let app: INestApplication<App>;

  afterEach(async () => {
    if (app) {
      await app.close();
    }
    if (originalMaxBars === undefined) delete process.env.BACKTEST_MAX_BARS;
    else process.env.BACKTEST_MAX_BARS = originalMaxBars;
    if (originalRateMax === undefined)
      delete process.env.BACKTEST_RATE_LIMIT_MAX_REQUESTS;
    else process.env.BACKTEST_RATE_LIMIT_MAX_REQUESTS = originalRateMax;
  });

  async function boot(): Promise<string> {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email: `${crypto.randomUUID()}@example.com` })
      .expect(201);
    return response.body.access_token as string;
  }

  it('maps an impossible date span to BACKTEST_BAR_LIMIT_EXCEEDED', async () => {
    process.env.BACKTEST_MAX_BARS = '1';
    const token = await boot();
    await request(app.getHttpServer())
      .post('/api/backtests')
      .set('Authorization', `Bearer ${token}`)
      .send({
        strategy_id: crypto.randomUUID(),
        symbol: 'AAPL',
        timeframe: '1d',
        start_date: '2026-01-01',
        end_date: '2026-01-03',
      })
      .expect(400)
      .expect((response) => {
        expect(response.body.code).toBe('BACKTEST_BAR_LIMIT_EXCEEDED');
      });
  });

  it('rate-limits POST only and leaves list reads available', async () => {
    process.env.BACKTEST_RATE_LIMIT_MAX_REQUESTS = '1';
    const token = await boot();
    const authorization = `Bearer ${token}`;
    const body = {
      strategy_id: crypto.randomUUID(),
      symbol: 'AAPL',
      timeframe: '1d',
      start_date: SEED_EQUITY_SAMPLE.start,
      end_date: SEED_EQUITY_SAMPLE.end,
    };
    await request(app.getHttpServer())
      .post('/api/backtests')
      .set('Authorization', authorization)
      .send(body)
      .expect(404);
    await request(app.getHttpServer())
      .post('/api/backtests')
      .set('Authorization', authorization)
      .send(body)
      .expect(429)
      .expect((response) => {
        expect(response.body.code).toBe('RATE_LIMITED');
      });
    await request(app.getHttpServer())
      .get('/api/backtests')
      .set('Authorization', authorization)
      .expect(200);
  });
});

describe('Milestone 4 paper trading (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  async function register(email = `${crypto.randomUUID()}@example.com`) {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email })
      .expect(201);
    return response.body.access_token as string;
  }

  it('provisions exactly one $100k account and guards every trading route', async () => {
    const token = await register();
    const authorization = `Bearer ${token}`;
    await request(app.getHttpServer())
      .get('/api/paper-account')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body).toEqual({
          id: 1,
          base_currency: 'USD',
          starting_balance: '100000.00',
          cash_balance: '100000.00',
          created_at: expect.any(String),
        });
      });
    await request(app.getHttpServer())
      .get('/api/paper-account')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => expect(response.body.id).toBe(1));

    for (const [method, path] of [
      ['get', '/api/paper-account'],
      ['get', '/api/trading/positions'],
      ['get', '/api/trading/portfolio-summary'],
      ['get', '/api/trading/orders'],
      ['get', '/api/trading/executions'],
      ['post', '/api/trading/orders'],
    ] as const) {
      await request(app.getHttpServer())[method](path).expect(401);
    }
  });

  it('fills, values, lists, and idempotently replays a fractional BUY', async () => {
    const token = await register();
    const authorization = `Bearer ${token}`;
    const body = {
      symbol: 'AAPL',
      side: 'BUY',
      quantity: '10.5',
      client_order_id: 'e2e-buy-1',
    };
    const first = await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send(body)
      .expect(200);
    expect(first.body.order).toMatchObject({
      symbol: 'AAPL',
      side: 'BUY',
      quantity: '10.50000000',
      status: 'FILLED',
      avg_fill_price: expect.stringMatching(/^\d+\.\d{8}$/),
      client_order_id: 'e2e-buy-1',
    });

    const afterFill = await request(app.getHttpServer())
      .get('/api/paper-account')
      .set('Authorization', authorization)
      .expect(200);
    expect(afterFill.body.cash_balance).not.toBe('100000.00');
    const replay = await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send(body)
      .expect(200);
    expect(replay.body.order.id).toBe(first.body.order.id);
    await request(app.getHttpServer())
      .get('/api/paper-account')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) =>
        expect(response.body.cash_balance).toBe(afterFill.body.cash_balance),
      );

    await request(app.getHttpServer())
      .get('/api/trading/positions')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body.positions).toEqual([
          {
            symbol: 'AAPL',
            quantity: '10.50000000',
            avg_cost: first.body.order.avg_fill_price,
          },
        ]);
      });
    await request(app.getHttpServer())
      .get('/api/trading/portfolio-summary')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body).toEqual({
          cash_balance: afterFill.body.cash_balance,
          total_position_value: expect.stringMatching(/^\d+\.\d{2}$/),
          total_equity: expect.stringMatching(/^\d+\.\d{2}$/),
          unrealized_pnl_total: '0.00',
          realized_pnl_total: '0.00',
          total_pnl: '0.00',
        });
      });
    await request(app.getHttpServer())
      .get('/api/trading/orders?status=FILLED&symbol=AAPL&limit=1')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body.orders).toHaveLength(1);
        expect(response.body.has_more).toBe(false);
      });
    await request(app.getHttpServer())
      .get('/api/trading/executions?symbol=AAPL&limit=1')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => {
        expect(response.body.executions).toHaveLength(1);
        expect(response.body.executions[0]).toMatchObject({
          symbol: 'AAPL',
          side: 'BUY',
          quantity: '10.50000000',
          price: first.body.order.avg_fill_price,
          notional: expect.stringMatching(/^\d+\.\d{2}$/),
        });
      });
  });

  it('persists business rejections without executions or balance mutation', async () => {
    const token = await register();
    const authorization = `Bearer ${token}`;
    const rejected = await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({
        symbol: 'AAPL',
        side: 'BUY',
        quantity: '1000',
        client_order_id: 'too-big',
      })
      .expect(200);
    expect(rejected.body.order).toMatchObject({
      status: 'REJECTED',
      reject_reason: 'MAX_ORDER_NOTIONAL',
    });
    await request(app.getHttpServer())
      .get('/api/paper-account')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) =>
        expect(response.body.cash_balance).toBe('100000.00'),
      );
    await request(app.getHttpServer())
      .get('/api/trading/executions')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => expect(response.body.executions).toEqual([]));

    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({
        symbol: 'AAPL',
        side: 'SELL',
        quantity: '1',
        client_order_id: 'no-position',
      })
      .expect(200)
      .expect((response) => {
        expect(response.body.order.status).toBe('REJECTED');
        expect(response.body.order.reject_reason).toBe('INSUFFICIENT_POSITION');
      });
  });

  it('partially sells, closes at zero, and prevents semantic idempotency reuse', async () => {
    const token = await register();
    const authorization = `Bearer ${token}`;
    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({
        symbol: 'AAPL',
        side: 'BUY',
        quantity: '2.25',
        client_order_id: 'open',
      })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({
        symbol: 'AAPL',
        side: 'SELL',
        quantity: '1.25',
        client_order_id: 'partial',
      })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/trading/positions')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) =>
        expect(response.body.positions[0].quantity).toBe('1.00000000'),
      );
    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({
        symbol: 'AAPL',
        side: 'SELL',
        quantity: '1',
        client_order_id: 'close',
      })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/trading/positions')
      .set('Authorization', authorization)
      .expect(200)
      .expect((response) => expect(response.body.positions).toEqual([]));

    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({
        symbol: 'AAPL',
        side: 'BUY',
        quantity: '3',
        client_order_id: 'open',
      })
      .expect(409)
      .expect((response) => expect(response.body.code).toBe('CONFLICT'));
  });

  it('strictly validates order and list inputs and hides inactive symbols', async () => {
    const token = await register();
    const authorization = `Bearer ${token}`;
    for (const body of [
      { symbol: 'AAPL', side: 'BUY', quantity: 1 },
      { symbol: 'AAPL', side: 'BUY', quantity: '0' },
      { symbol: 'AAPL', side: 'BUY', quantity: '1.000000001' },
      { symbol: 'AAPL', side: 'BUY', quantity: '1', order_type: 'MARKET' },
    ]) {
      await request(app.getHttpServer())
        .post('/api/trading/orders')
        .set('Authorization', authorization)
        .send(body)
        .expect(400)
        .expect((response) =>
          expect(response.body.code).toBe('VALIDATION_ERROR'),
        );
    }
    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', authorization)
      .send({ symbol: 'DELISTED', side: 'BUY', quantity: '1' })
      .expect(404);
    await request(app.getHttpServer())
      .get('/api/trading/orders?limit=201')
      .set('Authorization', authorization)
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/trading/executions?offset=10001')
      .set('Authorization', authorization)
      .expect(400);
  });

  it('keeps paper accounts, orders, and views owner-scoped', async () => {
    const first = await register('paper-owner-1@example.com');
    const second = await register('paper-owner-2@example.com');
    await request(app.getHttpServer())
      .post('/api/trading/orders')
      .set('Authorization', `Bearer ${first}`)
      .send({ symbol: 'AAPL', side: 'BUY', quantity: '1' })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/trading/orders')
      .set('Authorization', `Bearer ${second}`)
      .expect(200)
      .expect((response) => expect(response.body.orders).toEqual([]));
    await request(app.getHttpServer())
      .get('/api/trading/portfolio-summary')
      .set('Authorization', `Bearer ${second}`)
      .expect(200)
      .expect((response) => {
        expect(response.body.total_equity).toBe('100000.00');
        expect(response.body.total_position_value).toBe('0.00');
      });
  });
});

describe('Milestone 6 Kernel AI (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    process.env.AI_ENABLED = 'true';
    process.env.AI_PROVIDER = 'stub';
    process.env.AI_DAILY_CALL_LIMIT = '20';
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  async function register(email: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ email })
      .expect(201);
    return response.body.access_token as string;
  }

  function definition() {
    return {
      indicators: [
        { id: 'fast', type: 'SMA', params: { period: 2 }, source: 'close' },
        { id: 'unused', type: 'EMA', params: { period: 30 }, source: 'close' },
      ],
      entry: {
        logic: 'AND',
        conditions: [
          { left: { price: 'close' }, op: 'gt', right: { literal: 0 } },
        ],
      },
      exit: {
        logic: 'AND',
        conditions: [
          { left: { price: 'close' }, op: 'lt', right: { literal: 0 } },
        ],
      },
      risk: {
        stop_loss: { type: 'percent', value: 5 },
        take_profit: { type: 'percent', value: 2 },
      },
    };
  }

  it('explains and validates owned strategies with stub provider', async () => {
    const token = await register('kernel-strategy@example.com');
    const authorization = `Bearer ${token}`;
    const strategy = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send({
        name: 'Kernel Strategy',
        asset_type: 'EQUITY',
        timeframe: '1d',
        definition: definition(),
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/ai/explain-strategy')
      .set('Authorization', authorization)
      .send({ strategy_id: strategy.body.id })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          disclaimer: expect.stringContaining('Not financial advice'),
          confidence: 'MEDIUM',
          explanation: expect.stringContaining('Kernel Strategy'),
          warnings: [],
        });
        expect(res.body.ai_request_id).toEqual(expect.any(String));
      });

    await request(app.getHttpServer())
      .post('/api/ai/validate-strategy')
      .set('Authorization', authorization)
      .send({ strategy_id: strategy.body.id })
      .expect(200)
      .expect((res) => {
        expect(res.body.disclaimer).toContain('Not financial advice');
        expect(
          res.body.warnings.map((item: { code: string }) => item.code),
        ).toEqual(
          expect.arrayContaining([
            'UNREFERENCED_INDICATOR',
            'RISK_REWARD_NOT_POSITIVE',
          ]),
        );
      });

    const other = await register('kernel-other@example.com');
    await request(app.getHttpServer())
      .post('/api/ai/explain-strategy')
      .set('Authorization', `Bearer ${other}`)
      .send({ strategy_id: strategy.body.id })
      .expect(404)
      .expect((res) => {
        expect(res.body.code).toBe('STRATEGY_NOT_FOUND');
      });
  });

  it('explains backtests and suggests improvements', async () => {
    const token = await register('kernel-backtest@example.com');
    const authorization = `Bearer ${token}`;
    const strategy = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', authorization)
      .send({
        name: 'Kernel Backtest Strategy',
        asset_type: 'EQUITY',
        timeframe: '1d',
        definition: {
          indicators: [
            { id: 'fast', type: 'SMA', params: { period: 2 }, source: 'close' },
          ],
          entry: {
            logic: 'AND',
            conditions: [
              { left: { price: 'close' }, op: 'gt', right: { literal: 0 } },
            ],
          },
          exit: {
            logic: 'AND',
            conditions: [
              { left: { price: 'close' }, op: 'lt', right: { literal: 0 } },
            ],
          },
          risk: {
            stop_loss: { type: 'percent', value: 2 },
            take_profit: { type: 'percent', value: 500 },
          },
        },
      })
      .expect(201);

    const created = await request(app.getHttpServer())
      .post('/api/backtests')
      .set('Authorization', authorization)
      .send({
        strategy_id: strategy.body.id,
        symbol: 'aapl',
        timeframe: '1d',
        start_date: SEED_EQUITY_SAMPLE.start,
        end_date: SEED_EQUITY_SAMPLE.end,
      });
    expect(created.status).toBe(200);

    await request(app.getHttpServer())
      .post('/api/ai/explain-backtest')
      .set('Authorization', authorization)
      .send({ backtest_run_id: created.body.run.id })
      .expect(200)
      .expect((res) => {
        expect(res.body.explanation).toContain(created.body.run.id);
        expect(res.body.disclaimer).toContain('Not financial advice');
        expect(Array.isArray(res.body.issues)).toBe(true);
      });

    await request(app.getHttpServer())
      .post('/api/ai/suggest-improvements')
      .set('Authorization', authorization)
      .send({
        strategy_id: strategy.body.id,
        backtest_run_id: created.body.run.id,
      })
      .expect(200)
      .expect((res) => {
        expect(res.body.suggestions.length).toBeGreaterThan(0);
        expect(res.body.confidence).toBe('MEDIUM');
      });
  });

  it('returns AI_DISABLED when the flag is off', async () => {
    await app.close();
    process.env.AI_ENABLED = 'false';
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = createApp(moduleFixture) as INestApplication<App>;
    await app.init();

    const token = await register('kernel-disabled@example.com');
    const strategy = await request(app.getHttpServer())
      .post('/api/strategies')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Disabled AI Strategy',
        asset_type: 'EQUITY',
        timeframe: '1d',
        definition: definition(),
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/ai/explain-strategy')
      .set('Authorization', `Bearer ${token}`)
      .send({ strategy_id: strategy.body.id })
      .expect(503)
      .expect((res) => {
        expect(res.body.code).toBe('AI_DISABLED');
      });

    process.env.AI_ENABLED = 'true';
  });
});
