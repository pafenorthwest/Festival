# Production PostgreSQL backups

This runbook installs the production PostgreSQL backup script and schedules it
with a systemd timer. The timer runs daily at **1:00 AM Pacific time**. The
script writes a verified custom-format dump to the mounted backup volume,
deletes dumps older than 30 days, and attempts to make each published dump
owned by `webadmin:webadmin`. It publishes the dump before changing ownership
so a failed `chown` does not discard a valid backup.

The service runs as `root` because it uses Docker and changes the published
file owner. Backup files are created with mode `600`; make sure `webadmin` can
traverse the mounted volume and owns the backup directory.

## Install and enable the schedule

Run these commands on the production host from the root of a clean Festival
checkout. Confirm the volume path and production database settings in
`festival-db-backup.sh` before installation.

```bash
sudo mountpoint -q /mnt/volume_sfo2_1795363182056
sudo -u webadmin test -x /mnt/volume_sfo2_1795363182056
sudo install -d -o webadmin -g webadmin -m 0700 /mnt/volume_sfo2_1795363182056/festival-backups
sudo install -o root -g root -m 0755 cloud-setup/backup/festival-db-backup.sh /usr/local/bin/festival-db-backup.sh
sudo install -o root -g root -m 0644 cloud-setup/backup/festival-db-backup.service /etc/systemd/system/festival-db-backup.service
sudo install -o root -g root -m 0644 cloud-setup/backup/festival-db-backup.timer /etc/systemd/system/festival-db-backup.timer
sudo systemd-analyze calendar '*-*-* 01:00:00 America/Los_Angeles'
sudo systemctl daemon-reload
sudo systemctl enable --now festival-db-backup.timer
```

Check the next run and timer state:

```bash
sudo systemctl list-timers festival-db-backup.timer
sudo systemctl status festival-db-backup.timer --no-pager
```

Run a backup immediately and inspect its logs:

```bash
sudo systemctl start festival-db-backup.service
sudo systemctl status festival-db-backup.service --no-pager
sudo journalctl -u festival-db-backup.service -n 100 --no-pager
```

The service logs an error and exits unsuccessfully if ownership cannot be
changed, but leaves the already-published, verified dump in place. The systemd
journal will show that ownership needs attention.

## Change the schedule

Edit `/etc/systemd/system/festival-db-backup.timer` and update its
`OnCalendar` value. For example, to run at 2:30 AM Pacific time, use:

```ini
OnCalendar=*-*-* 02:30:00 America/Los_Angeles
```

Validate the calendar expression, reload systemd, and restart the timer so the
new schedule takes effect:

```bash
sudo systemd-analyze calendar '*-*-* 02:30:00 America/Los_Angeles'
sudo systemctl daemon-reload
sudo systemctl restart festival-db-backup.timer
sudo systemctl list-timers festival-db-backup.timer
```

## Stop or resume scheduled backups

Stop and disable future scheduled runs while leaving the service and existing
backup files installed:

```bash
sudo systemctl disable --now festival-db-backup.timer
```

This stops the timer; it does not stop a backup service that is already
running. To interrupt a backup in progress, stop the service separately:

```bash
sudo systemctl stop festival-db-backup.service
```

Resume the daily schedule with:

```bash
sudo systemctl enable --now festival-db-backup.timer
```

To remove the schedule entirely, disable the timer first, then remove its unit
files and reload systemd:

```bash
sudo systemctl disable --now festival-db-backup.timer
sudo systemctl stop festival-db-backup.service
sudo rm /etc/systemd/system/festival-db-backup.timer /etc/systemd/system/festival-db-backup.service
sudo systemctl daemon-reload
```

Removing the units does not remove the installed script or any backup files.
