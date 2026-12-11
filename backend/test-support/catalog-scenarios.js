import assert from 'node:assert/strict';

const prefix = '/api/v1';
const pine = '00000000-0000-4000-8000-000000000101';
const apple = '00000000-0000-4000-8000-000000000102';
const draft = '00000000-0000-4000-8000-000000000103';

export async function catalogScenarios(t, app, migrator, reader) {
  const get = path => app.inject(prefix + path);

  await t.test('reads localized references and paginates published plants by stable cursor', async () => {
    const first = await get('/plants?category=DEMO-PLANTS&limit=1');
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json().items.map(item => item.id), [pine]);
    assert.equal(first.json().nextCursor, pine);
    const second = (await get('/plants?category=DEMO-PLANTS&limit=1&cursor=' + pine)).json();
    assert.deepEqual(second.items.map(item => item.id), [apple]);
    assert.equal(second.nextCursor, null);

    const units = (await get('/reference/units')).json().items;
    assert.ok(units.some(item => item.code === 'DEMO-PIECE' && item.decimalPlaces === 0 && item.nameKk === 'Сынақ дана'));
    const categories = (await get('/reference/plant-categories')).json().items;
    assert.ok(categories.some(item => item.code === 'DEMO-CONIFERS' && item.parentCode === 'DEMO-PLANTS'));
    assert.equal((await get('/reference/regions?limit=1')).json().items.length, 1);
  });

  await t.test('searches aliases, languages and cultivars while hiding drafts and archived variants', async () => {
    for (const phrase of [' сосна  ПРИМЕР ', 'ҚАРАҒАЙЫ', 'testiana', 'КОМПАКТ']) {
      const result = await get('/plants?q=' + encodeURIComponent(phrase));
      assert.equal(result.statusCode, 200, phrase);
      assert.ok(result.json().items.some(item => item.id === pine), phrase);
    }
    for (const phrase of ['Закрытый синоним', 'Архивный сорт', '%']) {
      const result = await get('/plants?q=' + encodeURIComponent(phrase));
      assert.deepEqual(result.json(), { items: [], nextCursor: null });
    }
    const found = await get('/plants/' + pine);
    assert.equal(found.statusCode, 200);
    const { plant } = found.json();
    assert.deepEqual(plant.aliases, [{ language: 'ru', name: 'Сосна пример' }]);
    assert.equal(plant.variants.length, 1);
    assert.equal(plant.variants[0].minHeightCm, 25);
    assert.equal(plant.variants[0].maxHeightCm, 50);
    assert.equal(plant.variants[0].unitCode, 'DEMO-PIECE');
    assert.equal((await get('/plants/' + draft)).statusCode, 404);
    for (const path of ['/plants?limit=101', '/plants?cursor=wrong', '/plants?q=%20', '/plants?city=bad', '/reference/not-supported']) {
      assert.equal((await get(path)).statusCode, 400, path);
    }
  });

  await t.test('constrains normalized duplicates, ordered sizes and the catalog application role', async () => {
    await assert.rejects(migrator.query(`
      INSERT INTO dendro.plants (category_code, name_ru, name_kk)
      VALUES ('DEMO-CONIFERS', '  ТЕСТОВАЯ   сосна ', 'Басқа сынақ')
    `), { code: '23505' });
    await assert.rejects(migrator.query(`
      INSERT INTO dendro.plant_aliases (plant_id, language, name) VALUES ($1, 'ru', 'СОСНА   пример')
    `, [pine]), { code: '23505' });
    await assert.rejects(migrator.query(`
      INSERT INTO dendro.plant_variants (plant_id, cultivar, unit_code)
      VALUES ($1, 'архивный СОРТ', 'DEMO-PIECE')
    `, [pine]), { code: '23505' });
    await assert.rejects(migrator.query(`
      INSERT INTO dendro.plant_variants (plant_id, min_height_cm, max_height_cm, unit_code)
      VALUES ($1, 50, 25, 'DEMO-PIECE')
    `, [pine]), { code: '23514' });
    await assert.rejects(reader.query('SELECT * FROM dendro.plants'), { code: '42501' });
    await assert.rejects(reader.query('DELETE FROM dendro.public_plants WHERE id = $1', [pine]), { code: '42501' });
    assert.equal((await reader.query('SELECT id FROM dendro.public_plants WHERE id = $1', [draft])).rowCount, 0);
  });
}
