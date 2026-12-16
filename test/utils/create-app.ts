import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/filters/global-exception.filter.js';
import { PrismaExceptionFilter } from '../../src/common/filters/prisma-exception.filter.js';
import { LoggerInterceptor } from '../../src/common/interceptors/logger.interceptor.js';
import { TransformInterceptor } from '../../src/common/interceptors/transform.interceptor.js';
import { createValidationPipe } from '../../src/common/pipes/validation.pipe.config.js';

/**
 * Boots AppModule with the same wiring as main.ts. Keep the two in sync:
 * a test app without the filters or the prefix proves nothing about production.
 */
export async function createApp(
  customize: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) =>
    builder,
) {
  const moduleRef = await customize(
    Test.createTestingModule({ imports: [AppModule] }),
  ).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  const config = app.get(ConfigService);
  app.set('trust proxy', config.getOrThrow<number>('TRUST_PROXY_HOPS'));
  app.setGlobalPrefix('api');
  const allowedOrigins = config
    .getOrThrow<string>('FRONTEND_URL')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors({
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalInterceptors(
    new LoggerInterceptor(),
    new TransformInterceptor(),
  );
  app.useGlobalFilters(
    new GlobalExceptionFilter(),
    new PrismaExceptionFilter(),
  );
  await app.init();
  return { app, moduleRef };
}
