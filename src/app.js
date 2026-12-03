import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  WalletError,
  createAccount,
  deposit,
  getBalance,
  transfer
} from './wallet.js';

const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const accountIdParamSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[1-9][0-9]*$' } }
};
const amountSchema = { type: 'integer', minimum: 1, maximum: MAX_SAFE_INTEGER };
const accountIdSchema = { type: 'integer', minimum: 1, maximum: MAX_SAFE_INTEGER };

function parseId(value) {
  if (!/^\d+$/.test(value)) {
    return NaN;
  }
  return Number(value);
}

function formatValue(value) {
  return value === undefined ? '<missing>' : JSON.stringify(value);
}

function validationMessage(error, request, invalidAmount) {
  if (invalidAmount) {
    return `Field "amount" must be a positive whole number of paise; received ${formatValue(request.body?.amount)}. Provide a valid amount.`;
  }

  const validation = error.validation?.[0];
  const field = validation?.params?.missingProperty
    ?? validation?.instancePath?.split('/').filter(Boolean).pop()
    ?? 'request';
  const value = request.body?.[field] ?? request.params?.[field];
  return value === undefined
    ? `Field "${field}" is required. Provide a value for this field.`
    : `Field "${field}" has invalid value ${formatValue(value)}. Provide a valid value.`;
}

function sendError(reply, request, error) {
  if (error instanceof WalletError) {
    return reply.code(error.status).send({
      error: { code: error.code, message: error.message }
    });
  }

  const statusCode = Number.isInteger(error.statusCode) && error.statusCode >= 400
    ? error.statusCode
    : 500;
  const invalidAmount = Array.isArray(error.validation)
    && error.validation.some((item) => item.instancePath?.endsWith('/amount')
      || item.params?.missingProperty === 'amount');
  const code = invalidAmount
    ? 'INVALID_AMOUNT'
    : statusCode === 404
    ? 'NOT_FOUND'
    : statusCode < 500
      ? 'VALIDATION_ERROR'
      : 'INTERNAL_ERROR';
  const message = invalidAmount
    ? validationMessage(error, request, true)
    : statusCode === 400 && error.code === 'FST_ERR_CTP_INVALID_JSON_BODY'
    ? 'The request body contains invalid JSON. Send a valid JSON object.'
    : statusCode < 500
      ? validationMessage(error, request, false)
      : 'An unexpected error occurred.';

  return reply.code(statusCode).send({ error: { code, message } });
}

export async function buildApp(db) {
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: false } }
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Wallet API',
        description: 'A wallet API that stores money as whole paise.',
        version: '1.0.0'
      },
      tags: [{ name: 'accounts' }, { name: 'transfers' }]
    }
  });
  await app.register(swaggerUi, { routePrefix: '/documentation' });

  app.setErrorHandler((error, request, reply) => sendError(reply, request, error));
  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${request.method} ${request.url} was not found. Use a documented API route.`
      }
    });
  });

  app.post('/accounts', {
    schema: {
      tags: ['accounts'],
      summary: 'Create an account',
      response: { 201: { type: 'object', properties: { id: { type: 'integer' }, balance: { type: 'integer' } } } }
    }
  }, async (_request, reply) => {
    return reply.code(201).send(createAccount(db));
  });

  app.post('/accounts/:id/deposits', {
    schema: {
      tags: ['accounts'],
      summary: 'Deposit paise into an account',
      params: accountIdParamSchema,
      headers: { type: 'object', properties: { 'idempotency-key': { type: 'string' } } },
      body: { type: 'object', required: ['amount'], properties: { amount: amountSchema }, additionalProperties: false },
      response: { 200: { type: 'object', properties: { id: { type: 'integer' }, balance: { type: 'integer' } } } }
    }
  }, async (request, reply) => {
    const id = parseId(request.params.id);
    const amount = request.body?.amount;
    const result = deposit(db, id, amount, request.headers['idempotency-key']);
    return reply.code(result.status).send(result.body);
  });

  app.get('/accounts/:id', {
    schema: {
      tags: ['accounts'],
      summary: 'Read an account balance',
      params: accountIdParamSchema,
      response: { 200: { type: 'object', properties: { id: { type: 'integer' }, balance: { type: 'integer' } } } }
    }
  }, async (request, reply) => {
    return reply.send(getBalance(db, parseId(request.params.id)));
  });

  app.post('/transfers', {
    schema: {
      tags: ['transfers'],
      summary: 'Transfer paise between accounts',
      headers: { type: 'object', properties: { 'idempotency-key': { type: 'string' } } },
      body: {
        type: 'object',
        required: ['fromId', 'toId', 'amount'],
        properties: {
          fromId: accountIdSchema,
          toId: accountIdSchema,
          amount: amountSchema
        },
        additionalProperties: false
      },
      response: {
        201: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            fromId: { type: 'integer' },
            toId: { type: 'integer' },
            amount: { type: 'integer' },
            createdAt: { type: 'string' }
          }
        }
      }
    }
  }, async (request, reply) => {
    const { fromId, toId, amount } = request.body ?? {};
    const result = transfer(db, fromId, toId, amount, request.headers['idempotency-key']);
    return reply.code(result.status).send(result.body);
  });

  return app;
}
