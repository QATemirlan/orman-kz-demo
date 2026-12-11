export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.company_invitations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES dendro.companies(id) ON DELETE CASCADE,
      created_by uuid NOT NULL REFERENCES dendro.auth_users(id) ON DELETE CASCADE,
      address text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254),
      role text NOT NULL CHECK (role IN ('owner', 'manager', 'buyer', 'supplier')),
      token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
      accepted_at timestamptz,
      revoked_at timestamptz,
      CHECK (accepted_at IS NULL OR revoked_at IS NULL)
    );
    CREATE UNIQUE INDEX company_invitation_pending_idx ON dendro.company_invitations (company_id, address)
      WHERE accepted_at IS NULL AND revoked_at IS NULL;

    CREATE TABLE dendro.company_audit (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES dendro.companies(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES dendro.auth_users(id) ON DELETE SET NULL,
      member_id uuid REFERENCES dendro.auth_users(id) ON DELETE SET NULL,
      invitation_id uuid REFERENCES dendro.company_invitations(id) ON DELETE SET NULL,
      action text NOT NULL CHECK (action IN ('invited', 'invite_revoked', 'invite_accepted', 'role_changed', 'member_removed')),
      role text CHECK (role IN ('owner', 'manager', 'buyer', 'supplier')),
      occurred_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX company_audit_company_idx ON dendro.company_audit(company_id, occurred_at);

    CREATE FUNCTION dendro.keep_company_owner() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN
      IF OLD.role = 'owner' AND NOT (TG_OP = 'UPDATE' AND NEW.role = 'owner') THEN
        -- A changed parent row also invalidates a competing repeatable-read snapshot.
        UPDATE dendro.companies SET legal_name = legal_name WHERE id = OLD.company_id;
        IF FOUND AND NOT EXISTS (
          SELECT 1 FROM dendro.company_members WHERE company_id = OLD.company_id
            AND role = 'owner' AND user_id <> OLD.user_id
        ) THEN
          RAISE EXCEPTION 'A company must retain an owner' USING ERRCODE = '23514', CONSTRAINT = 'company_has_owner';
        END IF;
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER keep_company_owner
      BEFORE UPDATE OF role OR DELETE ON dendro.company_members
      FOR EACH ROW EXECUTE FUNCTION dendro.keep_company_owner();

    GRANT SELECT, INSERT ON dendro.company_invitations TO dendro_app;
    GRANT UPDATE (accepted_at, revoked_at) ON dendro.company_invitations TO dendro_app;
    GRANT UPDATE (role), DELETE ON dendro.company_members TO dendro_app;
    GRANT INSERT ON dendro.company_audit TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    REVOKE UPDATE (role), DELETE ON dendro.company_members FROM dendro_app;
    DROP TRIGGER keep_company_owner ON dendro.company_members;
    DROP FUNCTION dendro.keep_company_owner();
    DROP TABLE dendro.company_audit, dendro.company_invitations;
  `);
}
