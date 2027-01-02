#!/usr/bin/env bash

set -Eeuo pipefail
umask 077

export TZ=America/Los_Angeles

VOLUME="/mnt/volume_sfo2_1795363182056"
BACKUP_DIR="${VOLUME}/festival-backups"
CONTAINER="festival-cloud-postgres-1"
DB_NAME="festival_octv3_db"
DB_USER="festivaladmin"
RETENTION_DAYS=30

TIMESTAMP=$(date +%Y%m%d-%H%M%S)
BACKUP_FILE="${BACKUP_DIR}/${DB_NAME}-${TIMESTAMP}.dump"
TEMP_FILE="${BACKUP_FILE}.tmp"

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] $*"
}

# Prevent writing to the root disk if the volume is unmounted.
if ! mountpoint -q "$VOLUME"; then
    log "ERROR: Backup volume is not mounted."
    exit 1
fi

mkdir -p "$BACKUP_DIR"

# Prevent overlapping backup executions.
exec 9>"${BACKUP_DIR}/.backup.lock"
if ! flock -n 9; then
    log "ERROR: Another backup is running."
    exit 1
fi

# Remove incomplete backups on failure.
trap 'rm -f "$TEMP_FILE"' EXIT
trap 'log "ERROR: Backup failed at line $LINENO."' ERR

log "Starting backup of ${DB_NAME}"

# Create compressed PostgreSQL backup.
docker exec "$CONTAINER" \
    pg_dump \
    -U "$DB_USER" \
    -d "$DB_NAME" \
    --format=custom \
    --compress=6 \
    > "$TEMP_FILE"

# Verify the backup is not empty.
test -s "$TEMP_FILE"

# Verify the archive can be read.
docker exec -i "$CONTAINER" \
    pg_restore --list < "$TEMP_FILE" > /dev/null

# Publish the completed backup before changing ownership. If chown fails, the
# verified backup remains available with its current owner.
mv "$TEMP_FILE" "$BACKUP_FILE"
chown webadmin:webadmin "$BACKUP_FILE"

log "Backup completed: ${BACKUP_FILE}"
log "Backup size: $(du -h "$BACKUP_FILE" | cut -f1)"

# Delete backups older than the retention period.
find "$BACKUP_DIR" \
    -maxdepth 1 \
    -type f \
    -name "${DB_NAME}-*.dump" \
    -mtime "+${RETENTION_DAYS}" \
    -print -delete

log "Backup and retention cleanup complete."
