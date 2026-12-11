export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.telegram_imports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      update_id bigint NOT NULL UNIQUE CHECK (update_id >= 0),
      channel_id text NOT NULL CHECK (channel_id ~ '^-[1-9][0-9]{0,15}$'),
      message_id bigint NOT NULL CHECK (message_id > 0),
      source_at timestamptz NOT NULL,
      edited boolean NOT NULL,
      body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4096),
      received_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX telegram_import_order_idx ON dendro.telegram_imports(channel_id, message_id, source_at DESC, edited DESC, update_id DESC);
    CREATE TABLE dendro.telegram_import_reviews (
      import_id uuid PRIMARY KEY REFERENCES dendro.telegram_imports(id),
      actor_id uuid NOT NULL REFERENCES dendro.auth_users(id),
      note text NOT NULL CHECK (char_length(btrim(note)) BETWEEN 1 AND 500),
      reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE VIEW dendro.telegram_review_queue AS
      SELECT current_revision.* FROM (
        SELECT DISTINCT ON (channel_id, message_id) id, channel_id, message_id, source_at, edited, body
        FROM dendro.telegram_imports ORDER BY channel_id, message_id, source_at DESC, edited DESC, update_id DESC
      ) current_revision
      WHERE NOT EXISTS (SELECT 1 FROM dendro.telegram_import_reviews r WHERE r.import_id = current_revision.id);

    CREATE FUNCTION dendro.review_telegram_import(target uuid, session_hash bytea, rationale text)
    RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    DECLARE moderator uuid;
    BEGIN
      moderator := dendro.moderator_for(session_hash);
      IF moderator IS NULL THEN RETURN 'forbidden'; END IF;
      IF rationale IS NULL OR char_length(btrim(rationale)) NOT BETWEEN 1 AND 500 THEN RETURN 'invalid_request'; END IF;
      IF NOT EXISTS (SELECT 1 FROM dendro.telegram_review_queue q WHERE q.id = target) THEN RETURN 'review_conflict'; END IF;
      INSERT INTO dendro.telegram_import_reviews (import_id, actor_id, note)
      VALUES (target, moderator, btrim(rationale)) ON CONFLICT (import_id) DO NOTHING;
      IF NOT FOUND THEN RETURN 'review_conflict'; END IF;
      RETURN 'reviewed';
    END;
    $$;
    REVOKE EXECUTE ON FUNCTION dendro.review_telegram_import(uuid, bytea, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION dendro.review_telegram_import(uuid, bytea, text) TO dendro_app;
    GRANT SELECT ON dendro.telegram_review_queue TO dendro_app;
    GRANT SELECT (update_id) ON dendro.telegram_imports TO dendro_app;
    GRANT INSERT (update_id, channel_id, message_id, source_at, edited, body) ON dendro.telegram_imports TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP FUNCTION dendro.review_telegram_import(uuid, bytea, text);
    DROP VIEW dendro.telegram_review_queue;
    DROP TABLE dendro.telegram_import_reviews, dendro.telegram_imports;
  `);
}
