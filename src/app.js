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

function errorResponse(error) {
  if (error instanceof WalletError) {
    return {
      statusCode: error.status,
      body: { error: { code: error.code, message: error.message } }
    };
  }

  return {
    statusCode: 500,
    body: { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } }
  };
}

export function buildApp(db) {
  const app = Fastify();

  app.post('/accounts', async (_request, reply) => {
    return reply.code(201).send(createAccount(db));
  });

  app.post('/accounts/:id/deposits', async (request, reply) => {
    try {
      const id = parseId(request.params.id);
      const amount = request.body?.amount;
      return reply.send(deposit(db, id, amount, request.headers['idempotency-key']));
    } catch (error) {
      const response = errorResponse(error);
      return reply.code(response.statusCode).send(response.body);
    }
  });

  app.get('/accounts/:id', async (request, reply) => {
    try {
      return reply.send(getBalance(db, parseId(request.params.id)));
    } catch (error) {
      const response = errorResponse(error);
      return reply.code(response.statusCode).send(response.body);
    }
  });

  app.post('/transfers', async (request, reply) => {
    try {
      const { fromId, toId, amount } = request.body ?? {};
      return reply
        .code(201)
        .send(transfer(db, fromId, toId, amount, request.headers['idempotency-key']));
    } catch (error) {
      const response = errorResponse(error);
      return reply.code(response.statusCode).send(response.body);
    }
  });

  return app;
}
