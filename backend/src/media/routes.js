import { bodySchema, protectSessionRoutes, readSession } from '../auth/http.js';
import { createAuthStore } from '../auth/store.js';
import { uuidField } from '../organizations/routes.js';
import { allowedTypes, completeMedia, maxBytes, readMedia, reserveMedia } from './store.js';

const idSchema = { params: { type: 'object', required: ['id'], properties: { id: uuidField } } };
const statuses = { not_found: 404, media_quota: 409, upload_closed: 409, invalid_media: 422 };

export async function mediaRoutes(app, { pool, origin }) {
  const auth = createAuthStore(pool);
  let uploadsInProgress = 0;
  protectSessionRoutes(app, origin);
  app.decorateRequest('mediaUploader', null);
  app.addHook('onRequest', async (request, reply) => {
    const digest = readSession(request.headers.cookie);
    const account = digest && await auth.findSession(digest);
    if (!account) return reply.code(401).send({ error: 'unauthenticated' });
    request.mediaUploader = account.id;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'invalid_request' });
    }
    request.log.error('Media request failed');
    return reply.code(500).send({ error: 'internal_error' });
  });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: maxBytes }, (_request, body, done) => done(null, body));

  app.post('/uploads', { schema: bodySchema({
    companyId: uuidField,
    mediaType: { type: 'string', enum: Object.keys(allowedTypes) },
    byteSize: { type: 'integer', minimum: 1, maximum: maxBytes },
    sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  }) }, async (request, reply) => {
    const result = await reserveMedia(pool, request.mediaUploader, request.body);
    if (result.error) return reply.code(statuses[result.error]).send({ error: result.error });
    return reply.code(201).send(result);
  });

  app.post('/uploads/:id/complete', {
    schema: idSchema,
    bodyLimit: maxBytes,
    onRequest: async (request, reply) => {
      if (request.headers['content-type'] !== 'application/octet-stream' || request.headers['content-encoding']) {
        return reply.code(415).send({ error: 'invalid_media_type' });
      }
      if (uploadsInProgress >= 4) return reply.header('Retry-After', '1').code(503).send({ error: 'upload_busy' });
      uploadsInProgress++;
      let released = false;
      function release() {
        if (released) return;
        released = true;
        uploadsInProgress--;
      }
      reply.raw.once('finish', release);
      reply.raw.once('close', release);
    },
  }, async (request, reply) => {
    if (!Buffer.isBuffer(request.body)) return reply.code(400).send({ error: 'invalid_request' });
    const result = await completeMedia(pool, request.params.id, request.mediaUploader, request.body);
    if (result.error) return reply.code(statuses[result.error]).send({ error: result.error });
    return reply.code(result.status === 'ready' ? 200 : 202).send(result);
  });

  app.get('/media/:id', { schema: idSchema }, async (request, reply) => {
    const media = await readMedia(pool, request.params.id, request.mediaUploader);
    if (!media) return reply.code(404).send({ error: 'not_found' });
    const extension = allowedTypes[media.media_type].extension;
    return reply.type('application/octet-stream')
      .header('Content-Disposition', `attachment; filename="dendro-file.${extension}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "sandbox; default-src 'none'")
      .send(media.bytes);
  });
}
