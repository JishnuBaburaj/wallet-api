import Fastify from 'fastify';
import {
  WalletError,
  createAccount,
  deposit,
  getBalance,
  transfer
} from './wallet.js';

function parseId(value) {
  if (!/^\d+$/.test(value)) {
    return NaN;
  }
  return Number(value);
}

function sendError(reply, error) {
  if (error instanceof WalletError) {
    return reply.code(error.status).send({
      error: { code: error.code, message: error.message }
    });
  }

  const statusCode = Number.isInteger(error.statusCode) && error.statusCode >= 400
    ? error.statusCode
    : 500;
  const code = statusCode === 404
    ? 'NOT_FOUND'
    : statusCode < 500
      ? 'VALIDATION_ERROR'
      : 'INTERNAL_ERROR';
  const message = statusCode === 400 && error.code === 'FST_ERR_CTP_INVALID_JSON_BODY'
    ? 'We could not read this request. Please try again.'
    : statusCode < 500
      ? error.message
      : 'An unexpected error occurred.';

  return reply.code(statusCode).send({ error: { code, message } });
}

export function buildApp(db) {
  const app = Fastify();

  app.setErrorHandler((error, _request, reply) => sendError(reply, error));
  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({
      error: { code: 'NOT_FOUND', message: 'We could not find what you were looking for.' }
    });
  });

  app.post('/accounts', async (_request, reply) => {
    return reply.code(201).send(createAccount(db));
  });

  app.post('/accounts/:id/deposits', async (request, reply) => {
    const id = parseId(request.params.id);
    const amount = request.body?.amount;
    return reply.send(deposit(db, id, amount, request.headers['idempotency-key']));
  });

  app.get('/accounts/:id', async (request, reply) => {
    return reply.send(getBalance(db, parseId(request.params.id)));
  });

  app.post('/transfers', async (request, reply) => {
    const { fromId, toId, amount } = request.body ?? {};
    return reply
      .code(201)
      .send(transfer(db, fromId, toId, amount, request.headers['idempotency-key']));
  });

  return app;
}
