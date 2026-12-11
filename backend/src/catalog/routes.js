const plantId = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' };
const code = { type: 'string', pattern: '^[A-Z][A-Z0-9-]{1,31}$' };
const limitField = { type: 'string', pattern: '^(?:[1-9][0-9]?|100)$' };

const plantFields = `p.id, p.category_code AS "categoryCode", p.name_ru AS "nameRu",
  p.name_kk AS "nameKk", p.botanical_name AS "botanicalName"`;

const references = {
  'plant-categories': { table: 'plant_categories', extra: 'parent_code AS "parentCode"' },
  regions: { table: 'regions', extra: 'parent_code AS "parentCode"' },
  units: { table: 'units', extra: 'decimal_places AS "decimalPlaces"' },
};

function querySchema(properties) {
  return { type: 'object', properties, additionalProperties: false };
}

function page(rows, limit, key) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1)[key] : null };
}

export async function catalogRoutes(app, { pool }) {
  app.setErrorHandler((error, request, reply) => {
    if (error.validation) return reply.code(400).send({ error: 'invalid_request' });
    request.log.error('Catalog read failed');
    return reply.code(503).send({ error: 'catalog_unavailable' });
  });

  app.get('/plants', {
    schema: { querystring: querySchema({ category: code, cursor: plantId, limit: limitField, q: { type: 'string', minLength: 1, maxLength: 80 } }) },
  }, async (request, reply) => {
    const { category, cursor, q, limit = '25' } = request.query;
    const term = q?.normalize('NFKC').trim();
    if (q !== undefined && !term) return reply.code(400).send({ error: 'invalid_request' });

    const { rows } = await pool.query(`
      WITH RECURSIVE categories(code) AS (
        SELECT code FROM dendro.plant_categories WHERE code = $1
        UNION
        SELECT c.code FROM dendro.plant_categories c JOIN categories d ON c.parent_code = d.code
      ), search AS (SELECT dendro.catalog_name($3::text) AS term)
      SELECT ${plantFields} FROM dendro.public_plants p CROSS JOIN search
      WHERE ($1::text IS NULL OR p.category_code IN (SELECT code FROM categories))
        AND ($2::uuid IS NULL OR p.id > $2)
        AND (search.term IS NULL OR strpos(dendro.catalog_name(p.name_ru), search.term) > 0
          OR strpos(dendro.catalog_name(p.name_kk), search.term) > 0
          OR strpos(dendro.catalog_name(p.botanical_name), search.term) > 0
          OR EXISTS (SELECT 1 FROM dendro.public_plant_aliases a
            WHERE a.plant_id = p.id AND strpos(dendro.catalog_name(a.name), search.term) > 0)
          OR EXISTS (SELECT 1 FROM dendro.public_plant_variants v
            WHERE v.plant_id = p.id AND strpos(dendro.catalog_name(v.cultivar), search.term) > 0))
      ORDER BY p.id LIMIT $4
    `, [category, cursor, term, Number(limit) + 1]);
    return page(rows, Number(limit), 'id');
  });

  app.get('/plants/:id', {
    schema: { params: { type: 'object', required: ['id'], properties: { id: plantId } } },
  }, async (request, reply) => {
    const { rows: [plant] } = await pool.query(`
      SELECT ${plantFields},
        ARRAY(SELECT jsonb_build_object('language', a.language, 'name', a.name)
          FROM dendro.public_plant_aliases a WHERE a.plant_id = p.id ORDER BY a.language, a.id) AS aliases,
        ARRAY(SELECT jsonb_build_object('id', v.id, 'cultivar', v.cultivar, 'rootType', v.root_type,
            'minHeightCm', v.min_height_cm, 'maxHeightCm', v.max_height_cm, 'unitCode', v.unit_code)
          FROM dendro.public_plant_variants v WHERE v.plant_id = p.id ORDER BY v.id) AS variants
      FROM dendro.public_plants p WHERE p.id = $1
    `, [request.params.id]);
    return plant ? { plant } : reply.code(404).send({ error: 'not_found' });
  });

  app.get('/reference/:type', {
    schema: {
      params: { type: 'object', required: ['type'], properties: { type: { type: 'string', enum: Object.keys(references) } } },
      querystring: querySchema({ cursor: code, limit: limitField }),
    },
  }, async request => {
    const { table, extra } = references[request.params.type];
    const { cursor, limit = '25' } = request.query;
    const { rows } = await pool.query(`
      SELECT code, name_ru AS "nameRu", name_kk AS "nameKk", ${extra}
      FROM dendro.${table} WHERE ($1::text IS NULL OR code > $1)
      ORDER BY code LIMIT $2
    `, [cursor, Number(limit) + 1]);
    return page(rows, Number(limit), 'code');
  });
}
