export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.platform_moderators (
      user_id uuid PRIMARY KEY REFERENCES dendro.auth_users(id),
      revoked_at timestamptz
    );
    CREATE TABLE dendro.company_reviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id uuid NOT NULL REFERENCES dendro.companies(id),
      submitted_by uuid NOT NULL REFERENCES dendro.auth_users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'returned', 'rejected')),
      decided_by uuid REFERENCES dendro.auth_users(id),
      decided_at timestamptz,
      profile jsonb NOT NULL,
      reason text CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
      CHECK (
        (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL AND reason IS NULL)
        OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND reason IS NOT NULL)
      )
    );
    CREATE UNIQUE INDEX company_reviews_pending_idx ON dendro.company_reviews(company_id) WHERE status = 'pending';
    CREATE INDEX company_reviews_company_idx ON dendro.company_reviews(company_id, created_at DESC);
    CREATE INDEX company_reviews_queue_idx ON dendro.company_reviews(created_at, id) WHERE status = 'pending';

    CREATE FUNCTION dendro.company_review_profile(company_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
      SELECT jsonb_build_object('legalName', c.legal_name, 'bin', c.bin, 'regionCode', c.region_code,
        'buyer', c.buyer, 'supplier', c.supplier)
      FROM dendro.companies c WHERE c.id = company_id
    $$;
    CREATE FUNCTION dendro.capture_company_review_profile() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN
      NEW.profile := dendro.company_review_profile(NEW.company_id);
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER capture_company_review_profile BEFORE INSERT ON dendro.company_reviews
    FOR EACH ROW EXECUTE FUNCTION dendro.capture_company_review_profile();

    CREATE FUNCTION dendro.moderator_for(session_hash bytea) RETURNS uuid
    LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
      SELECT s.user_id FROM dendro.auth_sessions s
      JOIN dendro.auth_users u ON u.id = s.user_id
      JOIN dendro.platform_moderators m ON m.user_id = s.user_id
      WHERE s.token_hash = session_hash AND s.assurance = 'mfa' AND s.revoked_at IS NULL
        AND s.expires_at > clock_timestamp() AND u.mfa_required AND u.disabled_at IS NULL AND m.revoked_at IS NULL
    $$;

    CREATE FUNCTION dendro.decide_company_review(review_id uuid, session_hash bytea, decision text, rationale text)
    RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
    DECLARE
      target_company uuid;
      company_status text;
      moderator uuid;
    BEGIN
      moderator := dendro.moderator_for(session_hash);
      IF moderator IS NULL THEN RETURN 'forbidden'; END IF;
      IF decision NOT IN ('approved', 'returned', 'rejected') OR decision IS NULL
        OR rationale IS NULL OR char_length(btrim(rationale)) NOT BETWEEN 1 AND 500 THEN
        RETURN 'invalid_request';
      END IF;

      SELECT r.company_id INTO target_company FROM dendro.company_reviews r WHERE r.id = review_id;
      IF NOT FOUND THEN RETURN 'not_found'; END IF;
      SELECT c.status INTO company_status FROM dendro.companies c WHERE c.id = target_company FOR UPDATE;
      moderator := dendro.moderator_for(session_hash);
      IF moderator IS NULL OR EXISTS (
        SELECT 1 FROM dendro.company_members a WHERE a.company_id = target_company AND a.user_id = moderator
      ) THEN RETURN 'forbidden'; END IF;
      IF company_status <> 'draft' THEN RETURN 'review_conflict'; END IF;

      UPDATE dendro.company_reviews r
      SET status = decision, reason = btrim(rationale), decided_by = moderator, decided_at = clock_timestamp()
      WHERE r.id = review_id AND r.status = 'pending'
        AND (decision <> 'approved' OR r.profile = dendro.company_review_profile(target_company));
      IF NOT FOUND THEN RETURN 'review_conflict'; END IF;
      IF decision = 'approved' THEN
        UPDATE dendro.companies c SET status = 'verified' WHERE c.id = target_company;
      END IF;
      RETURN decision;
    END;
    $$;
    REVOKE EXECUTE ON FUNCTION dendro.moderator_for(bytea), dendro.decide_company_review(uuid, bytea, text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION dendro.moderator_for(bytea), dendro.decide_company_review(uuid, bytea, text, text) TO dendro_app;
    GRANT SELECT ON dendro.company_reviews TO dendro_app;
    GRANT INSERT (company_id, submitted_by) ON dendro.company_reviews TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql(`
    DROP FUNCTION dendro.decide_company_review(uuid, bytea, text, text), dendro.moderator_for(bytea);
    DROP TABLE dendro.company_reviews, dendro.platform_moderators;
    DROP FUNCTION dendro.capture_company_review_profile(), dendro.company_review_profile(uuid);
  `);
}
