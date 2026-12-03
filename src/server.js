import { openDatabase } from './db.js';
import { buildApp } from './app.js';

const databasePath = process.env.DATABASE_PATH ?? 'wallet.sqlite';
const port = Number(process.env.PORT ?? 3000);
const db = openDatabase(databasePath);
const app = await buildApp(db);

try {
  await app.listen({ port, host: '0.0.0.0' });
  const actualPort = app.server.address().port;
  console.log(`Wallet API listening on http://localhost:${actualPort}`);
  console.log(`Swagger UI available at http://localhost:${actualPort}/documentation`);
  console.log(`OpenAPI JSON available at http://localhost:${actualPort}/documentation/json`);
} catch (error) {
  console.error('Wallet API failed to start:', error);
  process.exit(1);
}
