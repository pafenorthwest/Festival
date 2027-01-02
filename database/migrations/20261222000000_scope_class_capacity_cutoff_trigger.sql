BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT pg_advisory_xact_lock(hashtextextended('orgs', 0));

DROP TRIGGER IF EXISTS lock_class_capacity_cutoff ON orgs.class_registrations;
DROP TRIGGER IF EXISTS lock_class_capacity_cutoff_insert ON orgs.class_registrations;
DROP TRIGGER IF EXISTS lock_class_capacity_cutoff_update ON orgs.class_registrations;
DROP TRIGGER IF EXISTS lock_class_capacity_cutoff_delete ON orgs.class_registrations;

CREATE TRIGGER lock_class_capacity_cutoff_delete
    AFTER DELETE ON orgs.class_registrations
    FOR EACH ROW
    WHEN ((old.state = 'registered'::text))
    EXECUTE FUNCTION orgs.lock_class_capacity_cutoff();

CREATE TRIGGER lock_class_capacity_cutoff_insert
    AFTER INSERT ON orgs.class_registrations
    FOR EACH ROW
    WHEN ((new.state = 'registered'::text))
    EXECUTE FUNCTION orgs.lock_class_capacity_cutoff();

CREATE TRIGGER lock_class_capacity_cutoff_update
    AFTER UPDATE ON orgs.class_registrations
    FOR EACH ROW
    WHEN (((old.state = 'registered'::text) OR (new.state = 'registered'::text)))
    EXECUTE FUNCTION orgs.lock_class_capacity_cutoff();

COMMIT;
