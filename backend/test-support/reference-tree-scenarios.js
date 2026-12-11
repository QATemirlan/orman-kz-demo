import assert from 'node:assert/strict';
import pg from 'pg';

export async function referenceTreeScenarios(t, migrationUrl, migrator, reader) {
  await t.test('rejects self, indirect and multi-row cycles in reference trees', async () => {
    for (const table of ['regions', 'plant_categories']) {
      await migrator.query(`
        INSERT INTO dendro.${table} (code, parent_code, name_ru, name_kk) VALUES
          ('DEMO-TREE-A', NULL, 'Тест', 'Сынақ'),
          ('DEMO-TREE-B', 'DEMO-TREE-A', 'Тест', 'Сынақ'),
          ('DEMO-TREE-C', 'DEMO-TREE-B', 'Тест', 'Сынақ')
      `);
      await assert.rejects(migrator.query(`
        UPDATE dendro.${table} SET parent_code = code WHERE code = 'DEMO-TREE-A'
      `), { code: '23514' });
      await assert.rejects(migrator.query(`
        UPDATE dendro.${table} SET parent_code = 'DEMO-TREE-C' WHERE code = 'DEMO-TREE-A'
      `), { code: '23514', constraint: table + '_acyclic' });
      await assert.rejects(migrator.query(`
        INSERT INTO dendro.${table} (code, parent_code, name_ru, name_kk) VALUES
          ('DEMO-PAIR-A', 'DEMO-PAIR-B', 'Тест', 'Сынақ'),
          ('DEMO-PAIR-B', 'DEMO-PAIR-A', 'Тест', 'Сынақ')
      `), { code: '23514', constraint: table + '_acyclic' });
      await migrator.query(`UPDATE dendro.${table} SET parent_code = NULL WHERE code = 'DEMO-TREE-C'`);
      await migrator.query(`UPDATE dendro.${table} SET parent_code = 'DEMO-TREE-C' WHERE code = 'DEMO-TREE-A'`);
    }
    await assert.rejects(reader.query('SELECT * FROM dendro.reference_tree_write_locks'), { code: '42501' });
  });

  await t.test('competing edits preserve valid trees under read committed and repeatable read', async () => {
    const other = new pg.Client({ connectionString: migrationUrl, connectionTimeoutMillis: 2000 });
    await other.connect();
    try {
      for (const [isolation, expected] of [['READ COMMITTED', '23514'], ['REPEATABLE READ', '40001']]) {
        await migrator.query(`
          UPDATE dendro.regions SET parent_code = NULL WHERE code IN ('DEMO-TREE-A', 'DEMO-TREE-C')
        `);
        await other.query('BEGIN ISOLATION LEVEL ' + isolation);
        const present = await other.query(`
          SELECT parent_code FROM dendro.regions WHERE code = 'DEMO-TREE-A'
        `);
        assert.equal(present.rows[0].parent_code, null);
        await migrator.query('BEGIN');
        try {
          await migrator.query(`
            UPDATE dendro.regions SET parent_code = 'DEMO-TREE-C' WHERE code = 'DEMO-TREE-A'
          `);
          const competing = assert.rejects(other.query(`
            UPDATE dendro.regions SET parent_code = 'DEMO-TREE-A' WHERE code = 'DEMO-TREE-C'
          `), { code: expected });
          await migrator.query('COMMIT');
          await competing;
        } finally {
          await migrator.query('ROLLBACK');
          await other.query('ROLLBACK');
        }
        const { rows } = await reader.query(`
          SELECT code, parent_code FROM dendro.regions WHERE code IN ('DEMO-TREE-A', 'DEMO-TREE-C') ORDER BY code
        `);
        assert.deepEqual(rows, [
          { code: 'DEMO-TREE-A', parent_code: 'DEMO-TREE-C' },
          { code: 'DEMO-TREE-C', parent_code: null },
        ]);
      }
    } finally {
      await other.end();
    }
  });
}
