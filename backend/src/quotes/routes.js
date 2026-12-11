import { bodySchema, uuidField } from '../auth/http.js';
import { quantityField, versionField } from '../requests/routes.js';
import { listQuotes, sendQuote, withdrawQuote } from './store.js';

const decimal = { type: 'string', pattern: '^(?:0|[1-9][0-9]{0,12})(?:[.][0-9]{1,2})?$' };
const options = {
  requestId: uuidField,
  requestVersion: versionField,
  idempotencyKey: uuidField,
  deliveryBy: { type: 'string', pattern: '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$' },
  deliveryKzt: decimal,
  note: { type: 'string', maxLength: 500 },
  lines: {
    type: 'array', minItems: 1, maxItems: 40, items: {
      type: 'object',
      required: ['line', 'quantity', 'priceKzt'],
      properties: { line: { type: 'integer', minimum: 1, maximum: 40 }, quantity: quantityField, priceKzt: decimal },
      additionalProperties: false,
    },
  },
};
const querystring = { type: 'object', properties: { cursor: uuidField }, additionalProperties: false };
const errors = { not_found: 404, forbidden: 403, invalid_quote: 422, quote_conflict: 409, request_conflict: 409 };

function params(...fields) {
  return { type: 'object', required: fields, properties: Object.fromEntries(fields.map(field => [field, uuidField])) };
}

function canonical(value) {
  const [integer, fraction = ''] = value.split('.');
  const significant = fraction.replace(/0+$/, '');
  return significant ? integer + '.' + significant : integer;
}

function normalize(input) {
  const date = Date.parse(input.deliveryBy);
  if (!Number.isFinite(date) || new Date(date).toISOString() !== input.deliveryBy ||
      new Set(input.lines.map(row => row.line)).size !== input.lines.length ||
      input.lines.some(row => Number(row.quantity) <= 0 || Number(row.priceKzt) <= 0)) return null;
  return {
    requestId: input.requestId.toLowerCase(), requestVersion: input.requestVersion,
    idempotencyKey: input.idempotencyKey.toLowerCase(), note: input.note.trim(),
    deliveryBy: input.deliveryBy, deliveryKzt: canonical(input.deliveryKzt),
    lines: input.lines.map(row => ({
      line: row.line, quantity: canonical(row.quantity), priceKzt: canonical(row.priceKzt),
    })).sort((a, b) => a.line - b.line),
  };
}

function replyWith(reply, result) {
  return result.error ? reply.code(errors[result.error]).send(result) : result;
}

export function registerQuotes(app, { pool }) {
  app.post('/companies/:companyId/quotes', { schema: { params: params('companyId'), ...bodySchema(options) }, bodyLimit: 16384 },
    async (request, reply) => {
      const input = normalize(request.body);
      if (!input) return replyWith(reply, { error: 'invalid_quote' });
      const result = await sendQuote(pool, request.params.companyId.toLowerCase(), request.accountId, input);
      if (result.error) return replyWith(reply, result);
      return reply.code(result.replay ? 200 : 201).send({ quote: result.quote });
    });

  app.get('/companies/:companyId/quotes', { schema: { params: params('companyId'), querystring } },
    async (request, reply) => replyWith(reply, await listQuotes(pool, request.params.companyId, request.accountId, true, request.query.cursor)));

  app.get('/companies/:companyId/requests/:id/quotes', { schema: { params: params('companyId', 'id'), querystring } },
    async (request, reply) => replyWith(reply, await listQuotes(
      pool, request.params.companyId, request.accountId, false, request.query.cursor, request.params.id,
    )));

  app.post('/companies/:companyId/quotes/:id/withdraw', { schema: { params: params('companyId', 'id') } },
    async (request, reply) => replyWith(reply, await withdrawQuote(pool, request.params.companyId, request.accountId, request.params.id)));
}
