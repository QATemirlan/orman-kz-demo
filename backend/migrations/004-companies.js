export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.companies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bin text NOT NULL UNIQUE CHECK (bin ~ '^[0-9]{12}$'),
      legal_name text NOT NULL CHECK (char_length(btrim(legal_name)) BETWEEN 2 AND 160),
      region_code text NOT NULL REFERENCES dendro.regions(code),
      buyer boolean NOT NULL,
      supplier boolean NOT NULL,
      status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified', 'suspended')),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (buyer OR supplier)
    );

    CREATE TABLE dendro.company_members (
      company_id uuid NOT NULL REFERENCES dendro.companies(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES dendro.auth_users(id) ON DELETE CASCADE,
      role text NOT NULL CHECK (role IN ('owner', 'manager', 'buyer', 'supplier')),
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (company_id, user_id)
    );

    CREATE INDEX company_members_user_idx ON dendro.company_members(user_id, company_id);
    GRANT SELECT ON dendro.companies, dendro.company_members TO dendro_app;
    GRANT INSERT (bin, legal_name, region_code, buyer, supplier) ON dendro.companies TO dendro_app;
    GRANT UPDATE (legal_name, region_code, buyer, supplier) ON dendro.companies TO dendro_app;
    GRANT INSERT ON dendro.company_members TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql('DROP TABLE dendro.company_members, dendro.companies');
}
