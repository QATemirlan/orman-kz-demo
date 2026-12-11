export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.regions (
      code text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9-]{1,31}$'),
      parent_code text REFERENCES dendro.regions(code),
      name_ru text NOT NULL CHECK (btrim(name_ru) <> ''),
      name_kk text NOT NULL CHECK (btrim(name_kk) <> ''),
      CHECK (parent_code <> code)
    );

    CREATE INDEX regions_parent_code_idx ON dendro.regions(parent_code);

    CREATE TABLE dendro.units (
      code text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9-]{1,31}$'),
      name_ru text NOT NULL CHECK (btrim(name_ru) <> ''),
      name_kk text NOT NULL CHECK (btrim(name_kk) <> ''),
      decimal_places smallint NOT NULL CHECK (decimal_places BETWEEN 0 AND 6)
    );

    CREATE TABLE dendro.plant_categories (
      code text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9-]{1,31}$'),
      parent_code text REFERENCES dendro.plant_categories(code),
      name_ru text NOT NULL CHECK (btrim(name_ru) <> ''),
      name_kk text NOT NULL CHECK (btrim(name_kk) <> ''),
      CHECK (parent_code <> code)
    );

    CREATE INDEX plant_categories_parent_code_idx ON dendro.plant_categories(parent_code);

    GRANT SELECT ON dendro.regions, dendro.units, dendro.plant_categories TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql('DROP TABLE dendro.plant_categories, dendro.units, dendro.regions');
}
