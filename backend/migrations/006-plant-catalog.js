export function up(pgm) {
  pgm.sql(`
    CREATE FUNCTION dendro.catalog_name(value text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog
    RETURN lower(btrim(regexp_replace(normalize(value, NFKC), '[[:space:]]+', ' ', 'g')));

    CREATE TABLE dendro.plants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      category_code text NOT NULL REFERENCES dendro.plant_categories(code),
      name_ru text NOT NULL CHECK (char_length(name_ru) <= 160 AND dendro.catalog_name(name_ru) <> ''),
      name_kk text NOT NULL CHECK (char_length(name_kk) <= 160 AND dendro.catalog_name(name_kk) <> ''),
      botanical_name text CHECK (char_length(botanical_name) <= 160 AND dendro.catalog_name(botanical_name) <> ''),
      status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived'))
    );

    CREATE UNIQUE INDEX plants_category_name_ru_idx ON dendro.plants (category_code, dendro.catalog_name(name_ru));
    CREATE UNIQUE INDEX plants_category_name_kk_idx ON dendro.plants (category_code, dendro.catalog_name(name_kk));
    CREATE UNIQUE INDEX plants_botanical_name_idx ON dendro.plants (dendro.catalog_name(botanical_name));
    CREATE INDEX plants_public_category_idx ON dendro.plants (category_code, id) WHERE status = 'published';

    CREATE TABLE dendro.plant_aliases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      plant_id uuid NOT NULL REFERENCES dendro.plants(id),
      language text NOT NULL CHECK (language IN ('ru', 'kk', 'la')),
      name text NOT NULL CHECK (char_length(name) <= 160 AND dendro.catalog_name(name) <> '')
    );
    CREATE UNIQUE INDEX plant_aliases_name_idx
      ON dendro.plant_aliases (plant_id, language, dendro.catalog_name(name));

    CREATE TABLE dendro.plant_variants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      plant_id uuid NOT NULL REFERENCES dendro.plants(id),
      cultivar text CHECK (char_length(cultivar) <= 120 AND dendro.catalog_name(cultivar) <> ''),
      cultivar_key text GENERATED ALWAYS AS (dendro.catalog_name(cultivar)) STORED,
      min_height_cm numeric(7,2),
      max_height_cm numeric(7,2),
      root_type text CHECK (root_type IN ('bare_root', 'root_ball', 'container')),
      unit_code text NOT NULL REFERENCES dendro.units(code),
      archived boolean NOT NULL DEFAULT false,
      CHECK ((min_height_cm IS NULL) = (max_height_cm IS NULL)),
      CHECK (min_height_cm >= 0 AND max_height_cm <= 25000 AND min_height_cm <= max_height_cm),
      UNIQUE NULLS NOT DISTINCT (plant_id, cultivar_key, min_height_cm, max_height_cm, root_type, unit_code)
    );
    CREATE INDEX plant_variants_unit_idx ON dendro.plant_variants (unit_code);

    CREATE VIEW dendro.public_plants WITH (security_barrier = true) AS
      SELECT id, category_code, name_ru, name_kk, botanical_name FROM dendro.plants WHERE status = 'published';
    CREATE VIEW dendro.public_plant_aliases WITH (security_barrier = true) AS
      SELECT a.id, a.plant_id, a.language, a.name FROM dendro.plant_aliases a
      JOIN dendro.public_plants p ON p.id = a.plant_id;
    CREATE VIEW dendro.public_plant_variants WITH (security_barrier = true) AS
      SELECT v.id, v.plant_id, v.cultivar, v.min_height_cm, v.max_height_cm, v.root_type, v.unit_code
      FROM dendro.plant_variants v JOIN dendro.public_plants p ON p.id = v.plant_id WHERE NOT v.archived;

    GRANT SELECT ON dendro.public_plants, dendro.public_plant_aliases, dendro.public_plant_variants TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP VIEW dendro.public_plant_variants, dendro.public_plant_aliases, dendro.public_plants;
    DROP TABLE dendro.plant_variants, dendro.plant_aliases, dendro.plants;
    DROP FUNCTION dendro.catalog_name(text);
  `);
}
