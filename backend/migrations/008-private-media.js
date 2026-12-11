export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.media_objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES dendro.companies(id),
      uploader_id uuid NOT NULL REFERENCES dendro.auth_users(id),
      media_type text NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
      byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 4194304),
      sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'quarantined', 'ready', 'rejected')),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
      CHECK (expires_at > created_at)
    );
    CREATE INDEX media_objects_company_idx ON dendro.media_objects(company_id);
    CREATE TABLE dendro.media_payloads (
      media_id uuid PRIMARY KEY REFERENCES dendro.media_objects(id) ON DELETE CASCADE,
      bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304)
    );
    CREATE VIEW dendro.ready_media_payloads WITH (security_barrier = true) AS
      SELECT p.media_id, p.bytes FROM dendro.media_payloads p
      JOIN dendro.media_objects m ON m.id = p.media_id WHERE m.status = 'ready';

    CREATE FUNCTION dendro.quarantine_media(object_id uuid) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
      WITH updated AS (
        UPDATE dendro.media_objects m SET status = 'quarantined'
        WHERE m.id = object_id AND m.status = 'pending'
          AND EXISTS (SELECT 1 FROM dendro.media_payloads p WHERE p.media_id = m.id
            AND octet_length(p.bytes) = m.byte_size AND sha256(p.bytes) = m.sha256)
        RETURNING m.id
      )
      SELECT EXISTS (SELECT 1 FROM updated)
    $$;
    REVOKE EXECUTE ON FUNCTION dendro.quarantine_media(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION dendro.quarantine_media(uuid) TO dendro_app;
    GRANT SELECT ON dendro.media_objects, dendro.ready_media_payloads TO dendro_app;
    GRANT INSERT (company_id, uploader_id, media_type, byte_size, sha256) ON dendro.media_objects TO dendro_app;
    GRANT INSERT ON dendro.media_payloads TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP FUNCTION dendro.quarantine_media(uuid);
    DROP VIEW dendro.ready_media_payloads;
    DROP TABLE dendro.media_payloads, dendro.media_objects;
  `);
}
