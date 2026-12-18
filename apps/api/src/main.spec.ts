import { AppConfigService } from './config/app-config.service';

const createMockApp = (port = 4000) => ({
  getHttpAdapter: jest.fn(() => ({ getInstance: () => ({ set: jest.fn() }) })),
  useLogger: jest.fn(),
  setGlobalPrefix: jest.fn(),
  useGlobalPipes: jest.fn(),
  useGlobalFilters: jest.fn(),
  enableCors: jest.fn(),
  enableShutdownHooks: jest.fn(),
  listen: jest.fn().mockResolvedValue(undefined),
  get: jest.fn((token) => {
    if (typeof token === 'function' && token.name === AppConfigService.name) {
      return {
        server: {
          port,
          host: '127.0.0.1',
          corsAllowedOrigins: ['http://localhost:4200'],
          trustedProxyCidrs: [],
          openApiEnabled: true,
        },
      };
    }
    return token;
  }),
});

const createMock = jest.fn();
const mockConfigureOpenApi = jest.fn();

jest.mock('@nestjs/core', () => ({
  NestFactory: {
    create: createMock,
  },
}));

jest.mock('./docs/openapi', () => ({
  configureOpenApi: mockConfigureOpenApi,
}));

describe('bootstrap', () => {
  beforeEach(() => {
    jest.resetModules();
    createMock.mockReset();
    mockConfigureOpenApi.mockReset();
  });

  it('boots the app with global pipes, filters, and logger', async () => {
    const mockApp = createMockApp(4567);
    createMock.mockResolvedValue(mockApp);

    jest.isolateModules(() => {
      require('./main');
    });
    await new Promise((resolve) => setImmediate(resolve));

    const [appModuleArg, optionsArg] = createMock.mock.calls[0];
    expect(appModuleArg).toBeDefined();
    expect(appModuleArg.name).toBe('AppModule');
    expect(optionsArg).toEqual({ bufferLogs: true });
    const loggerArg = mockApp.useLogger.mock.calls[0][0];
    expect(loggerArg).toBeDefined();
    expect(loggerArg.name).toBe('AppLogger');
    expect(mockApp.setGlobalPrefix).toHaveBeenCalledWith(
      'api',
      expect.objectContaining({ exclude: expect.any(Array) }),
    );
    expect(mockApp.enableShutdownHooks).toHaveBeenCalled();
    const filterArg = mockApp.useGlobalFilters.mock.calls[0][0];
    expect(filterArg).toBeDefined();
    expect(filterArg.name).toBe('GlobalHttpExceptionFilter');
    expect(
      mockApp.get.mock.calls.some(
        ([token]) =>
          typeof token === 'function' && token.name === AppConfigService.name,
      ),
    ).toBe(true);
    expect(mockApp.listen).toHaveBeenCalledWith(4567, '127.0.0.1');
    expect(mockConfigureOpenApi).toHaveBeenCalledWith(mockApp);
    expect(mockApp.enableCors).toHaveBeenCalledWith({
      origin: ['http://localhost:4200'],
      credentials: true,
    });
    expect(mockApp.useGlobalPipes).toHaveBeenCalledTimes(1);
    const pipeArg = mockApp.useGlobalPipes.mock.calls[0][0];
    expect(pipeArg).toBeDefined();
    expect(pipeArg.constructor?.name).toBe('ValidationPipe');
  });

  it('uses default config port when no override is provided', async () => {
    const mockApp = createMockApp();
    createMock.mockResolvedValue(mockApp);

    jest.isolateModules(() => {
      require('./main');
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockApp.listen).toHaveBeenCalledWith(4000, '127.0.0.1');
  });
});
