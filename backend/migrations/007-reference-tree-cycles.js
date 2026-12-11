const trees = ['plant_categories', 'regions'];

export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.reference_tree_write_locks (
      tree text PRIMARY KEY,
      revision boolean NOT NULL DEFAULT false
    );
    INSERT INTO dendro.reference_tree_write_locks (tree) VALUES ('plant_categories'), ('regions');
  `);

  for (const table of trees) {
    pgm.sql(`
      CREATE FUNCTION dendro.check_${table}_acyclic() RETURNS void
      LANGUAGE plpgsql SET search_path = pg_catalog AS $$
      BEGIN
        IF EXISTS (
          WITH RECURSIVE ancestry(origin, code) AS (
            SELECT code, parent_code FROM dendro.${table} WHERE parent_code IS NOT NULL
            UNION
            SELECT a.origin, parent.parent_code
            FROM ancestry a JOIN dendro.${table} parent ON parent.code = a.code
            WHERE parent.parent_code IS NOT NULL
          )
          SELECT 1 FROM ancestry WHERE origin = code
        ) THEN
          RAISE EXCEPTION 'Reference hierarchy cannot contain cycles'
            USING ERRCODE = '23514', CONSTRAINT = '${table}_acyclic';
        END IF;
      END;
      $$;

      CREATE FUNCTION dendro.guard_${table}_tree() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog AS $$
      BEGIN
        -- Serialize reference edits and make stale repeatable-read writers retry.
        UPDATE dendro.reference_tree_write_locks SET revision = NOT revision WHERE tree = '${table}';
        PERFORM dendro.check_${table}_acyclic();
        RETURN NULL;
      END;
      $$;

      CREATE TRIGGER guard_reference_tree
        AFTER INSERT OR UPDATE OF code, parent_code ON dendro.${table}
        FOR EACH STATEMENT EXECUTE FUNCTION dendro.guard_${table}_tree();
      SELECT dendro.check_${table}_acyclic();
    `);
  }
}

export function down(pgm) {
  for (const table of trees) {
    pgm.sql(`
      DROP TRIGGER guard_reference_tree ON dendro.${table};
      DROP FUNCTION dendro.guard_${table}_tree(), dendro.check_${table}_acyclic();
    `);
  }
  pgm.sql('DROP TABLE dendro.reference_tree_write_locks');
}
