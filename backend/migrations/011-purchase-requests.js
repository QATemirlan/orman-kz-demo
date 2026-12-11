export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.purchase_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES dendro.companies(id),
      closed_at timestamptz
    );
    CREATE INDEX purchase_requests_company_idx ON dendro.purchase_requests(company_id, id);

    CREATE TABLE dendro.purchase_request_versions (
      request_id uuid NOT NULL REFERENCES dendro.purchase_requests(id),
      version integer NOT NULL CHECK (version > 0),
      title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 120),
      region_code text NOT NULL REFERENCES dendro.regions(code),
      required_by timestamptz NOT NULL,
      allow_partial boolean NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (required_by > created_at),
      PRIMARY KEY (request_id, version)
    );
    CREATE TABLE dendro.purchase_request_items (
      request_id uuid NOT NULL,
      version integer NOT NULL,
      line integer NOT NULL CHECK (line BETWEEN 1 AND 40),
      variant_id uuid REFERENCES dendro.plant_variants(id),
      description text CHECK (char_length(btrim(description)) BETWEEN 2 AND 160),
      quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
      unit_code text NOT NULL REFERENCES dendro.units(code),
      CHECK ((variant_id IS NULL) <> (description IS NULL)),
      PRIMARY KEY (request_id, version, line),
      FOREIGN KEY (request_id, version) REFERENCES dendro.purchase_request_versions(request_id, version)
    );
    CREATE TABLE dendro.purchase_request_reviews (
      request_id uuid NOT NULL,
      version integer NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'returned', 'rejected')),
      submitted_at timestamptz NOT NULL DEFAULT now(),
      decided_by uuid REFERENCES dendro.auth_users(id),
      decided_at timestamptz,
      reason text,
      CHECK ((status = 'pending' AND decided_by IS NULL AND decided_at IS NULL AND reason IS NULL)
        OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
          AND reason IS NOT NULL AND char_length(btrim(reason)) BETWEEN 1 AND 500)),
      PRIMARY KEY (request_id, version),
      FOREIGN KEY (request_id, version) REFERENCES dendro.purchase_request_versions(request_id, version)
    );
    CREATE UNIQUE INDEX purchase_requests_pending_idx ON dendro.purchase_request_reviews(request_id) WHERE status = 'pending';

    CREATE VIEW dendro.published_purchase_requests WITH (security_barrier = true) AS
      SELECT q.id, q.company_id, v.version, v.title, v.region_code, v.required_by, v.allow_partial
      FROM dendro.purchase_requests q
      JOIN dendro.companies c ON c.id = q.company_id AND c.buyer AND c.status = 'verified'
      JOIN LATERAL (
        SELECT r.version FROM dendro.purchase_request_reviews r WHERE r.request_id = q.id AND r.status = 'approved'
        ORDER BY r.version DESC LIMIT 1
      ) r ON true
      JOIN dendro.purchase_request_versions v ON v.request_id = q.id AND v.version = r.version
      WHERE q.closed_at IS NULL AND v.required_by > statement_timestamp();
    CREATE VIEW dendro.published_purchase_request_items WITH (security_barrier = true) AS
      SELECT i.* FROM dendro.purchase_request_items i
      JOIN dendro.published_purchase_requests q ON q.id = i.request_id AND q.version = i.version;

    CREATE FUNCTION dendro.decide_purchase_request(target uuid, target_version integer, session_hash bytea, decision text, rationale text)
    RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    DECLARE
      company uuid;
      moderator uuid;
    BEGIN
      IF dendro.moderator_for(session_hash) IS NULL THEN RETURN 'forbidden'; END IF;
      IF decision IS NULL OR decision NOT IN ('approved', 'returned', 'rejected') OR rationale IS NULL
        OR char_length(btrim(rationale)) NOT BETWEEN 1 AND 500 THEN RETURN 'invalid_request'; END IF;
      SELECT q.company_id INTO company FROM dendro.purchase_requests q WHERE q.id = target;
      IF NOT FOUND THEN RETURN 'not_found'; END IF;
      PERFORM c.id FROM dendro.companies c WHERE c.id = company AND c.buyer AND c.status = 'verified' FOR UPDATE;
      IF NOT FOUND THEN RETURN 'request_conflict'; END IF;
      PERFORM q.id FROM dendro.purchase_requests q WHERE q.id = target AND q.closed_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN RETURN 'request_conflict'; END IF;
      moderator := dendro.moderator_for(session_hash);
      IF moderator IS NULL OR EXISTS (
        SELECT 1 FROM dendro.company_members m WHERE m.company_id = company AND m.user_id = moderator
      ) THEN RETURN 'forbidden'; END IF;
      IF decision = 'approved' AND NOT EXISTS (
        SELECT 1 FROM dendro.purchase_request_versions v WHERE v.request_id = target
          AND v.version = target_version AND v.required_by > clock_timestamp()
      ) THEN RETURN 'request_conflict'; END IF;
      UPDATE dendro.purchase_request_reviews r
      SET status = decision, decided_by = moderator, decided_at = clock_timestamp(), reason = btrim(rationale)
      WHERE r.request_id = target AND r.version = target_version AND r.status = 'pending';
      IF NOT FOUND THEN RETURN 'request_conflict'; END IF;
      RETURN decision;
    END;
    $$;
    REVOKE EXECUTE ON FUNCTION dendro.decide_purchase_request(uuid, integer, bytea, text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION dendro.decide_purchase_request(uuid, integer, bytea, text, text) TO dendro_app;
    GRANT SELECT ON dendro.purchase_requests, dendro.purchase_request_versions, dendro.purchase_request_items,
      dendro.purchase_request_reviews, dendro.published_purchase_requests, dendro.published_purchase_request_items TO dendro_app;
    GRANT INSERT (company_id) ON dendro.purchase_requests TO dendro_app;
    GRANT UPDATE (closed_at) ON dendro.purchase_requests TO dendro_app;
    GRANT INSERT ON dendro.purchase_request_versions, dendro.purchase_request_items TO dendro_app;
    GRANT INSERT (request_id, version) ON dendro.purchase_request_reviews TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP FUNCTION dendro.decide_purchase_request(uuid, integer, bytea, text, text);
    DROP VIEW dendro.published_purchase_request_items, dendro.published_purchase_requests;
    DROP TABLE dendro.purchase_request_reviews, dendro.purchase_request_items, dendro.purchase_request_versions, dendro.purchase_requests;
  `);
}
