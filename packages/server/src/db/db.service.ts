import { Injectable, OnApplicationShutdown, Logger } from '@nestjs/common';
import { Client, Pool, PoolClient } from 'pg';
import { config } from '../config';
import { SCHEMA } from './schema';

@Injectable()
export class DbService implements OnApplicationShutdown {
  private readonly log = new Logger('Db');
  readonly pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
    max: 10,
  });

  async migrate() {
    await this.pool.query(SCHEMA);
    this.log.log('Schema ready');
  }

  query<T extends Record<string, any> = any>(text: string, params: unknown[] = []) {
    return this.pool.query<T>(text, params);
  }

  async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      const r = await fn(c);
      await c.query('commit');
      return r;
    } catch (e) {
      await c.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  /**
   * Only one server runs the tables at a time. During a deploy the new server waits here until the old
   * one has saved its tables and let go. The lock lives on its own connection and ends with it.
   */
  async acquireTablesLock(): Promise<() => Promise<void>> {
    const c = new Client({ connectionString: config.databaseUrl, ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined });
    await c.connect();
    c.on('error', (e) => this.log.error(`tables lock connection: ${e.message}`));
    const started = Date.now();
    await c.query('select pg_advisory_lock($1)', [7254311]);
    const waited = Date.now() - started;
    if (waited > 200) this.log.log(`Took over the tables after ${waited} ms`);
    return async () => { await c.query('select pg_advisory_unlock($1)', [7254311]).catch(() => undefined); await c.end().catch(() => undefined); };
  }

  // Runs after every module's onModuleDestroy, so the tables can save themselves first.
  async onApplicationShutdown() { await this.pool.end().catch(() => undefined); }
}
