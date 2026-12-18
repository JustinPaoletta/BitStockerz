import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import {
  AppConfigService,
  loadAppConfig,
} from '../src/config/app-config.service';
import { configureApiPrefix } from '../src/common/http/api-prefix';
import { GlobalHttpExceptionFilter } from '../src/common/errors/http-exception.filter';

describe('public Apple app association and private API boundary', () => {
  let app: INestApplication<App>;
  const path = '/.well-known/apple-app-site-association';
  const apps = [
    'ABCDE12345.com.bitstockerz.research.staging',
    'ZYXWV54321.com.bitstockerz.research',
  ];
  let configuredApps = apps;
  const proxyKey = 'a'.repeat(64);

  beforeAll(async () => {
    const config = new AppConfigService();
    const server = loadAppConfig({
      NODE_ENV: 'test',
      PRIVATE_BETA_ENABLED: 'true',
      PRIVATE_BETA_PROXY_KEY: proxyKey,
      IOS_ASSOCIATED_APP_IDS: apps.join(','),
    }).server;
    jest.spyOn(config, 'server', 'get').mockImplementation(() => ({
      ...server,
      iosAssociatedAppIds: configuredApps,
    }));
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AppConfigService)
      .useValue(config)
      .compile();
    app = module.createNestApplication();
    configureApiPrefix(app);
    app.useGlobalFilters(app.get(GlobalHttpExceptionFilter));
    await app.init();
  });

  beforeEach(() => {
    configuredApps = apps;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('serves only configured App IDs at the public root without a redirect or proxy key', async () => {
    await request(app.getHttpServer())
      .get(path)
      .expect(200)
      .expect('Content-Type', /application\/json/)
      .expect((response) => {
        expect(response.headers.location).toBeUndefined();
        expect(response.body).toEqual({ webcredentials: { apps } });
      });
    await request(app.getHttpServer()).get(`/api${path}`).expect(404);
  });

  it('supports a public HEAD probe with JSON headers and no response body', async () => {
    await request(app.getHttpServer())
      .head(path)
      .expect(200)
      .expect('Content-Type', /application\/json/)
      .expect((response) => expect(response.text ?? '').toBe(''));
  });

  it.each(['GET', 'HEAD'])(
    'returns 404 for unconfigured %s association requests',
    async (method) => {
      configuredApps = [];
      const response = await (method === 'GET'
        ? request(app.getHttpServer()).get(path)
        : request(app.getHttpServer()).head(path));
      expect(response.status).toBe(404);
      expect(response.body.webcredentials).toBeUndefined();
    },
  );

  it('does not turn association aliases, other well-known resources or writes into public data routes', async () => {
    for (const value of [`${path}/`, path.toUpperCase()])
      await request(app.getHttpServer()).get(value).expect(401);
    await request(app.getHttpServer()).get('/.well-known/other').expect(404);
    await request(app.getHttpServer()).post(path).send({ apps }).expect(404);
    await request(app.getHttpServer()).get('/api/auth/providers').expect(401);
    await request(app.getHttpServer()).get('/api/me').expect(401);
    await request(app.getHttpServer()).post('/api/jobs').send({}).expect(401);
    await request(app.getHttpServer())
      .get('/api/auth/providers')
      .set('x-bitstockerz-beta-key', proxyKey)
      .expect(200);
  });
});
