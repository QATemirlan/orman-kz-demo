export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.listings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES dendro.companies(id),
      archived_at timestamptz
    );
    CREATE INDEX listings_company_idx ON dendro.listings(company_id, id);
    CREATE TABLE dendro.listing_versions (
      listing_id uuid NOT NULL REFERENCES dendro.listings(id),
      version integer NOT NULL CHECK (version > 0),
      variant_id uuid NOT NULL REFERENCES dendro.plant_variants(id),
      media_id uuid REFERENCES dendro.media_objects(id),
      unit_code text NOT NULL REFERENCES dendro.units(code),
      region_code text NOT NULL REFERENCES dendro.regions(code),
      quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
      price_kzt numeric(15,2) NOT NULL CHECK (price_kzt > 0),
      valid_until timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (listing_id, version),
      CHECK (valid_until > created_at)
    );
    CREATE TABLE dendro.listing_reviews (
      listing_id uuid NOT NULL,
      version integer NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'returned', 'rejected')),
      submitted_at timestamptz NOT NULL DEFAULT now(),
      decided_by uuid REFERENCES dendro.auth_users(id),
      decided_at timestamptz,
      reason text,
      PRIMARY KEY (listing_id, version),
      FOREIGN KEY (listing_id, version) REFERENCES dendro.listing_versions(listing_id, version),
      CHECK (
        (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL AND reason IS NULL)
        OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND
          reason IS NOT NULL AND char_length(btrim(reason)) BETWEEN 1 AND 500)
      )
    );
    CREATE UNIQUE INDEX listing_pending_idx ON dendro.listing_reviews(listing_id) WHERE status = 'pending';
    CREATE INDEX listing_review_queue_idx ON dendro.listing_reviews(submitted_at, listing_id) WHERE status = 'pending';

    CREATE VIEW dendro.published_listings WITH (security_barrier = true) AS
      SELECT l.id, l.company_id, p.plant_id, v.version, v.variant_id, v.unit_code, v.region_code, v.quantity, v.price_kzt, v.valid_until
      FROM dendro.listings l
      JOIN dendro.companies c ON c.id = l.company_id AND c.status = 'verified' AND c.supplier
      JOIN LATERAL (
        SELECT r.version FROM dendro.listing_reviews r WHERE r.listing_id = l.id AND r.status = 'approved'
        ORDER BY r.version DESC LIMIT 1
      ) r ON true
      JOIN dendro.listing_versions v ON v.listing_id = l.id AND v.version = r.version
      JOIN dendro.public_plant_variants p ON p.id = v.variant_id
      WHERE l.archived_at IS NULL AND v.valid_until > statement_timestamp();

    CREATE FUNCTION dendro.decide_listing_review(target_id uuid, target_version integer, session_hash bytea, decision text, rationale text)
    RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    DECLARE
      target_company uuid;
      moderator uuid;
    BEGIN
      IF dendro.moderator_for(session_hash) IS NULL THEN RETURN 'forbidden'; END IF;
      IF decision NOT IN ('approved', 'returned', 'rejected') OR decision IS NULL OR rationale IS NULL
        OR char_length(btrim(rationale)) NOT BETWEEN 1 AND 500 THEN RETURN 'invalid_request'; END IF;

      SELECT l.company_id INTO target_company FROM dendro.listings l WHERE l.id = target_id;
      IF NOT FOUND THEN RETURN 'not_found'; END IF;
      PERFORM c.id FROM dendro.companies c WHERE c.id = target_company AND c.status = 'verified' AND c.supplier FOR UPDATE;
      IF NOT FOUND THEN RETURN 'listing_conflict'; END IF;
      moderator := dendro.moderator_for(session_hash);
      IF moderator IS NULL OR EXISTS (
        SELECT 1 FROM dendro.company_members m WHERE m.company_id = target_company AND m.user_id = moderator
      ) THEN RETURN 'forbidden'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM dendro.listings l JOIN dendro.listing_versions v ON v.listing_id = l.id
        JOIN dendro.public_plant_variants p ON p.id = v.variant_id
        LEFT JOIN dendro.media_objects m ON m.id = v.media_id
        WHERE l.id = target_id AND l.archived_at IS NULL AND v.version = target_version
          AND (decision <> 'approved' OR (v.valid_until > clock_timestamp()
            AND (v.media_id IS NULL OR (m.status = 'ready' AND m.company_id = l.company_id))))
      ) THEN RETURN 'listing_conflict'; END IF;

      UPDATE dendro.listing_reviews r SET status = decision, decided_by = moderator, decided_at = clock_timestamp(), reason = btrim(rationale)
      WHERE r.listing_id = target_id AND r.version = target_version AND r.status = 'pending';
      IF NOT FOUND THEN RETURN 'listing_conflict'; END IF;
      RETURN decision;
    END;
    $$;
    REVOKE EXECUTE ON FUNCTION dendro.decide_listing_review(uuid, integer, bytea, text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION dendro.decide_listing_review(uuid, integer, bytea, text, text) TO dendro_app;
    GRANT SELECT ON dendro.listings, dendro.listing_versions, dendro.listing_reviews, dendro.published_listings TO dendro_app;
    GRANT INSERT (company_id) ON dendro.listings TO dendro_app;
    GRANT UPDATE (archived_at) ON dendro.listings TO dendro_app;
    GRANT INSERT ON dendro.listing_versions TO dendro_app;
    GRANT INSERT (listing_id, version) ON dendro.listing_reviews TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP FUNCTION dendro.decide_listing_review(uuid, integer, bytea, text, text);
    DROP VIEW dendro.published_listings;
    DROP TABLE dendro.listing_reviews, dendro.listing_versions, dendro.listings;
  `);
}
