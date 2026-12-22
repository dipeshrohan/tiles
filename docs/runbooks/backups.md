# Backups and restore (T5.14)

This runbook covers how Tiles' data is backed up, how to bring it back to a point in time, and the drill that proves it works. It applies to the managed cloud and to customer-hosted installs.

## What to back up

| What | How | Notes |
|---|---|---|
| The database (PostgreSQL with TimescaleDB) | Point-in-time recovery: base backups plus archived WAL | Holds everything: the ontology and its history, signals and readings, models and runs, warnings, insights, conversations, the audit log, and sealed credentials |
| Data keys (`TILES_DATA_KEYS`) | In your secrets manager, backed up by it | Never stored with the database backups, since they open the sealed credentials. Without them, the restored Teams webhook URLs can't be opened. With the Helm chart's generated key, back up the Secret `<release>-generated` |
| Other secrets | In your secrets manager | Database password, SMTP password, Anthropic API key |
| The identity provider | Its own backups (Keycloak's database, or your IdP's) | Tiles keeps only users' issuer and subject |

Edge agents need no backup. Their buffer only holds readings the API hasn't accepted yet, and a new agent can be registered.

## Targets

| | Target | How |
|---|---|---|
| Recovery point (data lost at most) | 5 minutes | WAL is archived every 5 minutes at the latest (`archive_timeout = 300`), or continuously with streaming archiving |
| Recovery time | 1 hour for a site's first year of data | [Measured](#measured-a-sites-first-year): 7.1 and 12.0 seconds with pgBackRest, on two machines, for a made-up plant's year, 111 tags (15.7 million readings, a 996 MB database), without the download from object storage. A bigger site's isn't measured: note its restore time each month |
| Retention | 35 days of point-in-time recovery, plus 12 monthly full backups (each restorable to when it was taken) | The first covers a mistake found weeks later; the second, one found months later, and the audit trail's needs |

Backups are encrypted (see [secrets and encryption](secrets-and-encryption.md)), kept in another region or site than the database, and readable only by the backup role.

## Managed PostgreSQL

Use a service that offers TimescaleDB, pgvector (0.7 or later, for document search) and point-in-time recovery:

- Timescale Cloud;
- Azure Database for PostgreSQL Flexible Server, with the `timescaledb` and `vector` extensions allow-listed;
- a self-managed server, below.

Amazon RDS doesn't offer TimescaleDB.

On the service, set:

- 35-day backup retention, with geo-redundant backup storage;
- storage and backups encrypted with your KMS key.

To restore, the service creates a new server at the chosen time. Then follow [After a restore](#after-a-restore).

## Self-managed PostgreSQL: pgBackRest

[pgBackRest](https://pgbackrest.org) takes the base backups and archives WAL to object storage, encrypted:

```ini
# /etc/pgbackrest/pgbackrest.conf
[global]
repo1-type=s3
repo1-s3-bucket=tiles-backups
repo1-s3-region=eu-west-1
repo1-s3-endpoint=s3.eu-west-1.amazonaws.com
repo1-path=/tiles
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=<from your secrets manager>
repo1-retention-full-type=time
repo1-retention-full=35
# Monthly full backups for a year, in a second repository (a bucket with object lock, if you can).
repo2-type=s3
repo2-s3-bucket=tiles-backups-monthly
repo2-s3-region=eu-west-1
repo2-s3-endpoint=s3.eu-west-1.amazonaws.com
repo2-path=/tiles
repo2-cipher-type=aes-256-cbc
repo2-cipher-pass=<from your secrets manager>
repo2-retention-full-type=count
repo2-retention-full=12
archive-async=y
compress-type=zst

[tiles]
pg1-path=/var/lib/postgresql/data
```

On Tiles' managed cloud (Azure, [deploy/terraform](../../deploy/terraform/README.md)), the repository is the storage account the Terraform makes. It takes no account keys: pgBackRest signs in as the nodes' identity, which may write to that container only.

```ini
repo1-type=azure
repo1-azure-account=<backup_storage.account, from the Terraform outputs>
repo1-azure-container=pgbackrest
repo1-azure-key-type=auto
```

```ini
# postgresql.conf
wal_level = replica
archive_mode = on
archive_command = 'pgbackrest --stanza=tiles archive-push %p'
archive_timeout = 300
```

pgBackRest connects to the database as `postgres`. If your server's superuser has another name (the TimescaleDB image names it after `POSTGRES_USER`), name it at the end of `pgbackrest.conf`, under `[tiles]`:

```ini
# The superuser, when it isn't postgres
pg1-user=tiles
```

Run the commands below as the `postgres` system user.

1. **Set up:**
   ```sh
   # Set up the repositories, and check that WAL reaches them
   pgbackrest --stanza=tiles stanza-create
   pgbackrest --stanza=tiles check
   ```
2. **Schedule (cron):**
   ```sh
   # Weekly: a full backup
   pgbackrest --stanza=tiles --repo=1 --type=full backup
   # Daily: a differential backup
   pgbackrest --stanza=tiles --repo=1 --type=diff backup
   # Monthly: a full backup to the second repository
   pgbackrest --stanza=tiles --repo=2 --type=full backup
   ```
   The second repository keeps the twelve latest and the WAL each one needs to be consistent, so these restore to the moment their backup ended, not to any point in between.
3. **Monitor:** alert when `pgbackrest info` shows no backup in the last 26 hours, or when `pg_stat_archiver.failed_count` grows.

The Helm chart's bundled database is for evaluation and has no backups. In production, set `database.bundled=false` and point Tiles at a database backed up as described here.

## Restoring to a point in time

When something was lost (a mistaken bulk delete, a bad import, a failed migration):

1. **Find the time just before it.** The audit log helps: `GET /sites/{id}/audit` lists who did what and when. Restore to a time in UTC.
2. **Stop the writers.** Scale the API and the jobs to zero (`kubectl scale deploy/tiles-api --replicas=0`, and suspend the CronJobs). Edge agents keep buffering on site meanwhile.
3. **Restore into a new data directory or server.** Keep the damaged one until the restore is checked.
   ```sh
   # Restore to just before the mistake
   pgbackrest --stanza=tiles --type=time --target="2026-10-09 14:51:37+00" \
     --target-action=promote --pg1-path=/var/lib/postgresql/restore restore
   ```
   Before you start PostgreSQL on it, set `pg1-path` in `pgbackrest.conf` to the new directory (as root). Otherwise the restored server can't archive its WAL, and nothing after the restore is backed up:
   ```sh
   # The new directory is the stanza's from now on
   sed -i 's#^pg1-path=.*#pg1-path=/var/lib/postgresql/restore#' /etc/pgbackrest/pgbackrest.conf
   ```
   Then start PostgreSQL and wait until `SELECT pg_is_in_recovery()` returns `false`.
4. **Check it** before pointing Tiles at it:
   - `tiles-migrate current` shows the expected revision;
   - the data from before the target is there (a site's latest readings, the last ontology commit);
   - the mistake is not;
   - the restored server archives its WAL, and has a full backup of its own:
     ```sh
     # After the restore
     pgbackrest --stanza=tiles check
     pgbackrest --stanza=tiles --repo=1 --type=full backup
     ```
5. **Point Tiles at it.** Update `tiles_database_url` in the secrets, then bring the API and jobs back:
   - with the Helm chart, change `secrets.revision` in the same `helm upgrade`;
   - the API's start runs `tiles-migrate upgrade`, which does nothing when the database is already at head.

## After a restore

- **Lost readings:** readings stored after the target time are gone. Edge agents delete readings once the API accepts them, so these can't be re-sent. Re-import them from the source (the historian, or a CSV file through the Import data page) if they matter.
- **Jobs catch up:** model bindings and detectors restart from where the restored database says they were (`done_until`, the detectors' saved state). Their next runs recompute what was lost.
- **Record it:** add an entry to the incident log saying what was restored, to when, and why. The audit log no longer shows the actions after the target.
- **Sealed credentials:** check them with a test notification. If they can't be opened, the data keys don't match the backup's; restore the keys from the secrets manager.

To copy a database to another server rather than restore it, use `pg_dump` and `pg_restore`. With TimescaleDB, both servers need the same extension version. Run `SELECT timescaledb_pre_restore();` before the restore and `SELECT timescaledb_post_restore();` after it.

## The drill

`deploy/backup/pitr-drill.sh` runs a full point-in-time recovery on Docker:

1. A TimescaleDB server archives its WAL, and gets Tiles' schema and the demo site.
2. Readings are written, a full backup is taken, and more readings are written.
3. A mistake deletes every reading, and the server is lost.
4. A new server restores the backup and replays the archive to just before the mistake.
5. The drill checks that:
   - every table is back exactly as it was, the readings and all others: its count of rows and a digest of them, documents' search vectors included;
   - the schema is back too: tables, indexes, row security, functions, roles and grants, and the extensions (TimescaleDB, pgvector) at their versions;
   - recovery stopped at the target;
   - with pgBackRest, the restored server archives its own WAL and can be backed up;
   - the schema is at head, and the API's role reads the whole site, and nothing when no site is named.
6. Last, it changes a reading and a document's vector, alters an extension's version, drops an index and turns one table's row security off on the restored server, and fails if its own comparison misses any of them.

It has two options:

| Option | Values |
|---|---|
| `--tool` | `basebackup` (the default): PostgreSQL's own `pg_basebackup` and a WAL archive. `pgbackrest`: the configuration and commands **of this page**, read from it and run, with both repositories on local volumes instead of object storage |
| `--scale` | `small` (the default): 8,000 readings, in about 20 seconds with `pg_basebackup` and about 55 seconds with pgBackRest on a 4-core machine. `year`: the die-casting sample plant's year, 8 to 13 minutes for each tool, depending on the machine (8 to 9 at 2.3 GHz, 12 to 13 at 2.1 GHz), nearly all of it loading, plus 3 to simulate the plant's files (`--plant <folder>` reuses files made before with `tiles-sample-plant generate die-casting --all --out <folder>`). It needs about 15 GB of free disk |

CI runs the small drill with both tools on every pull request (the **Restore drill** job), so a change to the schema, the image or this page's commands that breaks recovery is caught. The year's drill is a workflow run by hand (**Restore drill, a year of data**).

If it is stopped part-way, it ends as failed and removes its containers and volumes; `deploy/backup/pitr-drill-stop.sh` checks that, also in CI.

With pgBackRest, the drill reads these from this page, and fails when one is missing or doesn't work: `pgbackrest.conf`, `pg1-user`, the PostgreSQL settings, the set-up, the weekly, daily and monthly backups, the restore, the `pg1-path` step, and the check and backup after the restore. It also fails when either repository isn't encrypted, or when `archive_timeout` is longer than the [recovery point](#targets). It **doesn't** test the rest of the page:

- the object storage settings (`repo*-s3-*` and the Azure ones), which it replaces with local folders, and the retention settings' effect over weeks;
- restoring from the monthly repository;
- the monitoring, and the steps outside the database (stopping the writers, pointing Tiles at the new server).

### Measured: a site's first year

The times depend on the machine: a second one, slower, took 1.5 to 1.7 times as long.

| Tool | Restore time, 2.3 GHz | Restore time, 2.1 GHz |
|---|---:|---:|
| pgBackRest | **7.1 s** | **12.0 s** |
| `pg_basebackup` | **3.7 s** | **5.6 s** |

On the 2.3 GHz machine, step by step:

| Tool | Full backup | WAL replayed | Files restored | Start and replay |
|---|---:|---:|---:|---:|
| pgBackRest | 9.3 s | up to 40 MB | 5.7 s | 1.4 s |
| `pg_basebackup` | 2.2 s | up to 137 MB | 2.2 s | 1.5 s |

Measured on 2026-12-21 on cloud machines. The 2.3 GHz one (Xeon) has 4 cores and 15 GB of memory. Both used `timescale/timescaledb:2.30.2-pg17` and pgBackRest 2.57.0. pgBackRest also decrypts and decompresses, with one process (its `process-max` default).

**What was restored:** the die-casting sample plant's year, a made-up plant. That is 111 tags and 15,658,279 readings (15,602,204 from the historian and the shot curves, 56,075 stops and scrapped parts), with its plant model, planned stops, documents and 845,525 batch-table rows. Readings older than 7 days are compressed, as Tiles' policy leaves them. Signals that Tiles' own models would derive aren't included.

**How:** a week's worth of readings was written after the full backup (loaded in minutes, not over a week). With `pg_basebackup`, the WAL of all of them was replayed; with pgBackRest, that of the last day's, after the differential backup. Before the restore the machine's file cache was emptied, and the restored files were flushed to disk.

**What the time leaves out:**

- **The download.** The backup was on the same machine's disk. From object storage, add the time to fetch the repository's size over your link.
- **The people.** Finding the target time, stopping the writers, checking, and pointing Tiles at the new server come on top.
- **Bigger sites.** The time holds for this size only. Restore time grows with the database: at the [load test's](../load-test.md) rate (10,000 readings a second), a year is about 3 TB, which has **not** been measured. Time such a site's own restore in the monthly drill before you rely on the 1-hour target.

### Every month

Also restore the real backups into a scratch server:

1. Run steps 3 and 4 of [Restoring to a point in time](#restoring-to-a-point-in-time) with pgBackRest, or with your service's restore.
2. Use a target time of yesterday.
3. Record the result below. A failed drill is an incident.

| Date (UTC) | Backup | Restore time | Checked |
|---|---|---|---|
| 2026-12-21 | pgBackRest, the drill's year (simulated plant, 996 MB) | 7.1 s | By the drill: every table, the readings included (count and digest), and the schema |
| 2026-12-21 | `pg_basebackup`, the drill's year (simulated plant, 998 MB) | 3.7 s | By the drill: every table, the readings included (count and digest), and the schema |
| 2026-12-22 | pgBackRest, the drill's year (simulated plant, 993 MB), schema 0050 | 8.4 s | By the drill: every table, the readings and two documents' search vectors included (count and digest), the schema and the extensions |
