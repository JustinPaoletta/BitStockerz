import {
  Module,
  NestModule,
  MiddlewareConsumer,
  RequestMethod,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PrivateBetaGuard } from './common/http/private-beta.guard';
import { LoggerModule } from 'nestjs-pino';
import { AppController } from './app.controller';
import { AssociatedDomainsController } from './associated-domains/associated-domains.controller';
import { AppService } from './app.service';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { HealthController } from './health/health.controller';
import { HealthService } from './health/health.service';
import { ErrorTestController } from './error-test/error-test.controller';
import { ErrorTestEnabledGuard } from './error-test/error-test-enabled.guard';
import { buildPinoLoggerOptions } from './common/logging/pino.config';
import { GlobalHttpExceptionFilter } from './common/errors/http-exception.filter';
import { AppLogger } from './common/logging/app-logger';
import { AppConfigModule } from './config/app-config.module';
import { AppConfigService } from './config/app-config.service';
import { AuthModule } from './auth/auth.module';
import { JobsModule } from './jobs/jobs.module';
import { MarketDataModule } from './market-data/market-data.module';
import { MetricsInterceptor } from './observability/metrics.interceptor';
import { ObservabilityModule } from './observability/observability.module';
import { StrategiesModule } from './strategies/strategies.module';
import { BacktestModule } from './backtest/backtest.module';
import { TradingModule } from './trading/trading.module';
import { AiModule } from './ai/ai.module';
import { ProductModule } from './product/product.module';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    AuthModule,
    MarketDataModule,
    JobsModule,
    ObservabilityModule,
    StrategiesModule,
    BacktestModule,
    TradingModule,
    ProductModule,
    AiModule,
    LoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) =>
        buildPinoLoggerOptions(config.logging),
    }),
  ],
  controllers: [
    AppController,
    AssociatedDomainsController,
    HealthController,
    ErrorTestController,
  ],
  providers: [
    AppService,
    HealthService,
    ErrorTestEnabledGuard,
    GlobalHttpExceptionFilter,
    AppLogger,
    { provide: APP_GUARD, useClass: PrivateBetaGuard },
    {
      provide: APP_INTERCEPTOR,
      useClass: MetricsInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(RequestIdMiddleware)
      .forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
