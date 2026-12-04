BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS orgs.schedule_versions (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES orgs.organizations (id) ON DELETE CASCADE,
    festival_id TEXT NOT NULL REFERENCES orgs.festivals (id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL CHECK (version_number > 0),
    status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'superseded')),
    source_filename TEXT,
    idempotency_key TEXT,
    publish_idempotency_key TEXT,
    created_by_uid TEXT NOT NULL,
    published_by_uid TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    superseded_at TIMESTAMPTZ,
    CONSTRAINT schedule_versions_org_festival_version_unique UNIQUE (organization_id, festival_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_schedule_versions_org_festival_status
    ON orgs.schedule_versions (organization_id, festival_id, status, version_number DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_schedule_versions_one_published_per_festival
    ON orgs.schedule_versions (organization_id, festival_id)
    WHERE (status = 'published');

CREATE UNIQUE INDEX IF NOT EXISTS idx_schedule_versions_org_festival_idempotency
    ON orgs.schedule_versions (organization_id, festival_id, idempotency_key)
    WHERE (idempotency_key IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS idx_schedule_versions_org_festival_publish_idempotency
    ON orgs.schedule_versions (organization_id, festival_id, publish_idempotency_key)
    WHERE (publish_idempotency_key IS NOT NULL);

CREATE TABLE IF NOT EXISTS orgs.schedule_draft_rows (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES orgs.organizations (id) ON DELETE CASCADE,
    festival_id TEXT NOT NULL REFERENCES orgs.festivals (id) ON DELETE CASCADE,
    schedule_version_id TEXT NOT NULL REFERENCES orgs.schedule_versions (id) ON DELETE CASCADE,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    registration_id TEXT NOT NULL,
    section_start_raw TEXT NOT NULL,
    room_raw TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT schedule_draft_rows_version_row_number_unique UNIQUE (schedule_version_id, row_number)
);

CREATE INDEX IF NOT EXISTS idx_schedule_draft_rows_org_festival_version
    ON orgs.schedule_draft_rows (organization_id, festival_id, schedule_version_id, row_number);

CREATE TABLE IF NOT EXISTS orgs.schedule_assignments (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES orgs.organizations (id) ON DELETE CASCADE,
    festival_id TEXT NOT NULL REFERENCES orgs.festivals (id) ON DELETE CASCADE,
    schedule_version_id TEXT NOT NULL REFERENCES orgs.schedule_versions (id) ON DELETE CASCADE,
    class_registration_id TEXT NOT NULL REFERENCES orgs.class_registrations (id) ON DELETE RESTRICT,
    room_id TEXT NOT NULL REFERENCES orgs.rooms (id) ON DELETE RESTRICT,
    section_start_at TIMESTAMPTZ NOT NULL,
    section_start_local TEXT NOT NULL,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT schedule_assignments_version_registration_unique UNIQUE (schedule_version_id, class_registration_id)
);

CREATE INDEX IF NOT EXISTS idx_schedule_assignments_org_festival_version
    ON orgs.schedule_assignments (organization_id, festival_id, schedule_version_id);

CREATE INDEX IF NOT EXISTS idx_schedule_assignments_org_festival_registration
    ON orgs.schedule_assignments (organization_id, festival_id, class_registration_id);

COMMIT;
