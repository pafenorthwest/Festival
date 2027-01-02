BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(hashtextextended('orgs', 0));

CREATE UNIQUE INDEX IF NOT EXISTS idx_class_entitlements_active_child_class
  ON orgs.class_entitlements (organization_id, festival_class_id, child_id)
  WHERE status IN ('confirmed', 'waitlisted');

CREATE OR REPLACE FUNCTION orgs.lock_class_capacity_cutoff() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_SCHEMA || ':class-capacity-cutoff', 0));
    RETURN NULL;
END;
$$;

COMMIT;
