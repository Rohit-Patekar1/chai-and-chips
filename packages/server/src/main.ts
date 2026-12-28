import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from '@nestjs/common';
import { existsSync } from 'fs';
import { join, resolve } from 'path';
import { AppModule } from './app.module';
import { DbService } from './db/db.service';
import { TablesService } from './game/tables.service';
import { config } from './config';

async function bootstrap() {
  const log = new Logger('Main');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { cors: { origin: true } });
  app.enableShutdownHooks();
  const db = app.get(DbService);
  await db.migrate();

  // Serve the built web app from the same service (one deploy, one URL).
  const webDist = config.webDist || resolve(__dirname, '../../web/dist');
  if (existsSync(join(webDist, 'index.html'))) {
    app.useStaticAssets(webDist, { index: false, maxAge: '1h' });
    const indexFile = join(webDist, 'index.html');
    app.getHttpAdapter().getInstance().get(/^\/(?!api\/|socket\.io\/).*/, (_req: any, res: any) => res.sendFile(indexFile));
  } else {
    log.warn(`Web build not found at ${webDist}; API only`);
  }
  // Answer health checks straight away: during a deploy the old server only lets go of the tables
  // once this one is healthy, and the tables come back as soon as it does.
  await app.listen(config.port, '0.0.0.0');
  log.log(`Chai & Chips running on port ${config.port}`);
  await app.get(TablesService).init();
}
bootstrap();
