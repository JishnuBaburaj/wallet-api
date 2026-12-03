import { openDatabase } from './db.js';
import { buildApp } from './app.js';

const databasePath = process.env.DATABASE_PATH ?? 'wallet.sqlite';
const port = Number(process.env.PORT ?? 3000);
const db = openDatabase(databasePath);
const app = buildApp(db);

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
