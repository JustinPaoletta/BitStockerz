import { RequestMethod, type INestApplication } from '@nestjs/common';

export const APPLE_ASSOCIATION_PATH = '/.well-known/apple-app-site-association';

export function configureApiPrefix(app: INestApplication): void {
  app.setGlobalPrefix('api', {
    exclude: [
      { path: APPLE_ASSOCIATION_PATH, method: RequestMethod.GET },
      { path: APPLE_ASSOCIATION_PATH, method: RequestMethod.HEAD },
    ],
  });
}
