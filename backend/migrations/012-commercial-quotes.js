export function up(pgm) {
  pgm.sql(`
    CREATE TABLE dendro.quotes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id uuid NOT NULL,
      request_version integer NOT NULL,
      company_id uuid NOT NULL REFERENCES dendro.companies(id),
      idempotency_key uuid NOT NULL,
      payload_hash bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
      delivery_kzt numeric(15,2) NOT NULL CHECK (delivery_kzt >= 0),
      delivery_by timestamptz NOT NULL,
      note text NOT NULL CHECK (char_length(note) <= 500),
      sent_at timestamptz NOT NULL DEFAULT now(),
      withdrawn_at timestamptz,
      CHECK (delivery_by > sent_at),
      CHECK (withdrawn_at IS NULL OR withdrawn_at >= sent_at),
      FOREIGN KEY (request_id, request_version) REFERENCES dendro.purchase_request_versions(request_id, version),
      UNIQUE (company_id, idempotency_key),
      UNIQUE (id, request_id, request_version)
    );
    CREATE INDEX quotes_request_idx ON dendro.quotes(request_id, request_version, sent_at DESC);
    CREATE UNIQUE INDEX quotes_one_active_idx ON dendro.quotes(company_id, request_id, request_version) WHERE withdrawn_at IS NULL;

    CREATE TABLE dendro.quote_items (
      quote_id uuid NOT NULL,
      request_id uuid NOT NULL,
      request_version integer NOT NULL,
      request_line integer NOT NULL,
      quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
      price_kzt numeric(15,2) NOT NULL CHECK (price_kzt > 0),
      PRIMARY KEY (quote_id, request_line),
      FOREIGN KEY (quote_id, request_id, request_version) REFERENCES dendro.quotes(id, request_id, request_version),
      FOREIGN KEY (request_id, request_version, request_line) REFERENCES dendro.purchase_request_items(request_id, version, line)
    );
    GRANT SELECT ON dendro.quotes, dendro.quote_items TO dendro_app;
    GRANT INSERT (request_id, request_version, company_id, idempotency_key, payload_hash, delivery_kzt, delivery_by, note)
      ON dendro.quotes TO dendro_app;
    GRANT UPDATE (withdrawn_at) ON dendro.quotes TO dendro_app;
    GRANT INSERT ON dendro.quote_items TO dendro_app;
  `);
}

export function down(pgm) {
  pgm.sql('DROP TABLE dendro.quote_items, dendro.quotes');
}
