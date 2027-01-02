import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SQL } from "bun";

export type MigrationFile = {
	version: string;
	filename: string;
	path: string;
	sql: string;
	checksum: string;
};

export type MigrationRunOptions = {
	databaseUrl?: string;
	schema?: string;
	migrationsDir?: string;
	statementTimeout?: string;
};

export type MigrationRunResult = {
	applied: string[];
	skipped: string[];
};

type MigrationExecutionContext = {
	bootstrapBaseSchema: boolean;
	safeSchema: string;
	statementTimeout: string;
};

type AppliedMigration = Pick<MigrationFile, "filename" | "checksum">;

export const DEFAULT_MIGRATION_STATEMENT_TIMEOUT = "5min";

const DEFAULT_MIGRATIONS_DIR = resolve(import.meta.dir, "../database/migrations");
const SCHEMA_SNAPSHOT = resolve(
	import.meta.dir,
	"../database/postgres17-schema.sql",
);
const MIGRATION_FILENAME_PATTERN = /^\d{14}_[a-z0-9_]+\.sql$/;
const PSQL_META_COMMAND_PATTERN = /^\s*\\(copy|set|i|ir|echo|connect)\b/im;
const SCHEMA_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const STATEMENT_TIMEOUT_PATTERN = /^(?:0|[1-9]\d*(?:ms|s|min|h))$/;

const CHILD_NAME_PARTS_MIGRATION = {
	version: "20261207000000",
	filename: "20261207000000_festival_child_name_parts.sql",
	checksum: "977d1670f7a4cb67d9a412b5479e3071047ffee462988205a8a608646adafbfa",
};
const LEGACY_CHILD_ARCHIVE_FILENAME =
	"20261207000000_add_festival_children_archived_at.sql";
const CHILD_ARCHIVE_MIGRATION = {
	version: "20261208000000",
	filename: "20261208000000_add_festival_children_archived_at.sql",
	checksum: "6aae5515ae824841539c67201328e7e34e301b8578d2bf4358fdfbd1adfde079",
};

function requireEnvValue(
	env: Record<string, string | undefined>,
	key: string,
): string {
	const value = env[key]?.trim();
	if (!value) {
		throw new Error(`Missing required database environment variable: ${key}`);
	}
	return value;
}

function resolveSslMode(value: string | undefined): string {
	const normalized = value?.trim().toLowerCase();
	if (!normalized || normalized === "false" || normalized === "0") {
		return "disable";
	}
	return "require";
}

export function resolveDatabaseUrl(
	env: Record<string, string | undefined> = process.env,
): string {
	const directUrl =
		env.DATABASE_URL?.trim() || env.POSTGRES_INTEGRATION_URL?.trim();
	if (directUrl) {
		return directUrl;
	}

	const user = encodeURIComponent(requireEnvValue(env, "DB_USER"));
	const password = encodeURIComponent(requireEnvValue(env, "DB_PASSWORD"));
	const host = requireEnvValue(env, "DB_HOST");
	const port = requireEnvValue(env, "DB_PORT");
	const database = encodeURIComponent(requireEnvValue(env, "DATABASE"));
	const sslmode = resolveSslMode(env.DB_SSL);

	return `postgres://${user}:${password}@${host}:${port}/${database}?sslmode=${sslmode}`;
}

export function resolveMigrationStatementTimeout(
	raw?: string,
	env: Record<string, string | undefined> = process.env,
): string {
	const candidate = (raw ?? env.MIGRATION_STATEMENT_TIMEOUT)?.trim();
	if (!candidate) {
		return DEFAULT_MIGRATION_STATEMENT_TIMEOUT;
	}
	if (!STATEMENT_TIMEOUT_PATTERN.test(candidate)) {
		throw new Error(
			`Invalid migration statement_timeout "${candidate}". Expected "0" or a positive integer with ms, s, min, or h unit (for example "5min").`,
		);
	}
	return candidate;
}

export function computeMigrationChecksum(content: string): string {
	const normalized = content.replaceAll("\r\n", "\n");
	return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function discoverMigrations(
	migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): MigrationFile[] {
	const resolvedDir = resolve(migrationsDir);
	const entries = readdirSync(resolvedDir, { withFileTypes: true });
	const sqlFilenames = entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
		.map((entry) => entry.name)
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

	return sqlFilenames.map((filename) => {
		if (!MIGRATION_FILENAME_PATTERN.test(filename)) {
			throw new Error(
				`Invalid migration filename "${filename}". Expected YYYYMMDDHHMMSS_description.sql.`,
			);
		}
		const filePath = join(resolvedDir, filename);
		const sql = readFileSync(filePath, "utf8");
		if (PSQL_META_COMMAND_PATTERN.test(sql)) {
			throw new Error(
				`Migration "${filename}" contains psql meta-commands; move seed/psql scripts out of database/migrations and into database/seeds or database/bootstrap.`,
			);
		}
		return {
			version: filename.slice(0, 14),
			filename,
			path: filePath,
			sql,
			checksum: computeMigrationChecksum(sql),
		};
	});
}

export function stripOuterTransaction(sqlText: string): string {
	return sqlText
		.replace(/^\uFEFF?\s*BEGIN\s*;\s*/i, "")
		.replace(/\s*COMMIT\s*;\s*$/i, "")
		.trim();
}

function validateSchemaName(schema: string): string {
	if (!SCHEMA_NAME_PATTERN.test(schema)) {
		throw new Error(`Invalid database schema name: "${schema}".`);
	}
	return schema;
}

function rewriteSchemaReferences(sqlText: string, safeSchema: string): string {
	if (safeSchema === "orgs") {
		return sqlText;
	}
	return sqlText.replace(/\borgs\./g, `${safeSchema}.`);
}

async function ensureLedgerTable(
	reserved: Awaited<ReturnType<SQL["reserve"]>>,
	safeSchema: string,
): Promise<void> {
	await reserved.unsafe(`CREATE SCHEMA IF NOT EXISTS "${safeSchema}"`);
	await reserved.unsafe(
		`CREATE TABLE IF NOT EXISTS "${safeSchema}".schema_migrations (
			version text PRIMARY KEY,
			filename text NOT NULL,
			checksum text NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`,
	);
}

async function readAppliedLedger(
	reserved: Awaited<ReturnType<SQL["reserve"]>>,
	safeSchema: string,
): Promise<Map<string, AppliedMigration>> {
	const rows = await reserved.unsafe<
		Array<AppliedMigration & { version: string }>
	>(
		`SELECT version, filename, checksum FROM "${safeSchema}".schema_migrations`,
	);
	const ledger = new Map<string, AppliedMigration>();
	for (const row of rows) {
		ledger.set(row.version, {
			filename: row.filename,
			checksum: row.checksum,
		});
	}
	return ledger;
}

async function bootstrapEmptyOrgsSchema(
	reserved: Awaited<ReturnType<SQL["reserve"]>>,
): Promise<void> {
	const [state] = await reserved.unsafe<Array<{ is_empty: boolean }>>(`
		SELECT NOT EXISTS (
			SELECT 1
			FROM pg_catalog.pg_depend
			WHERE refclassid = 'pg_catalog.pg_namespace'::regclass
				AND refobjid = 'orgs'::regnamespace
				AND NOT (
					classid = 'pg_catalog.pg_class'::regclass
					AND objid = 'orgs.schema_migrations'::regclass
				)
		) AS is_empty
	`);
	if (!state?.is_empty) {
		return;
	}

	// The runner owns the schema and ledger. Keep the dump settings scoped
	// to bootstrap without overriding the configured statement timeout.
	const snapshot = readFileSync(SCHEMA_SNAPSHOT, "utf8")
		.replace(/^CREATE SCHEMA orgs;\r?\n/m, "")
		.replace(/^CREATE TABLE orgs\.schema_migrations \(\r?\n[\s\S]*?^\);\r?\n/m, "")
		.replace(
			/^ALTER TABLE ONLY orgs\.schema_migrations\r?\n[ \t]+ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY \(version\);\r?\n/m,
			"",
		)
		.replace(/^SET statement_timeout = 0;\r?\n/m, "")
		.replace(/^SET /gm, "SET LOCAL ")
		.replace(
			"set_config('search_path', '', false)",
			"set_config('search_path', '', true)",
		);

	await reserved.begin(async (tx) => {
		await tx.unsafe(snapshot);
	});
}

function findLegacyArchiveRepair(
	migrations: readonly MigrationFile[],
	migration: MigrationFile,
	existing: AppliedMigration,
	ledger: ReadonlyMap<string, AppliedMigration>,
): MigrationFile | undefined {
	if (
		migration.filename !== CHILD_NAME_PARTS_MIGRATION.filename ||
		existing.filename !== LEGACY_CHILD_ARCHIVE_FILENAME
	) {
		return undefined;
	}
	if (existing.checksum !== CHILD_ARCHIVE_MIGRATION.checksum) {
		throw new Error(
			"Cannot reconcile the legacy performer archive migration because its ledger checksum is unexpected.",
		);
	}
	const pair = migrations.filter(
		(file) =>
			file.version === CHILD_NAME_PARTS_MIGRATION.version ||
			file.version === CHILD_ARCHIVE_MIGRATION.version,
	);
	const [, archive] = pair;
	if (
		pair.length !== 2 ||
		migration.checksum !== CHILD_NAME_PARTS_MIGRATION.checksum ||
		archive?.filename !== CHILD_ARCHIVE_MIGRATION.filename ||
		archive.checksum !== CHILD_ARCHIVE_MIGRATION.checksum
	) {
		throw new Error(
			"Cannot reconcile the legacy performer archive migration without both exact canonical migration files.",
		);
	}
	if (ledger.has(archive.version)) {
		throw new Error(
			`Cannot reconcile the legacy performer archive migration because ledger version ${archive.version} is already occupied.`,
		);
	}
	return archive;
}

async function applyPendingMigration(
	reserved: Awaited<ReturnType<SQL["reserve"]>>,
	context: MigrationExecutionContext,
	migration: MigrationFile,
	relocatedArchive?: MigrationFile,
): Promise<void> {
	const stripped = stripOuterTransaction(migration.sql);
	const executableSql = rewriteSchemaReferences(stripped, context.safeSchema);
	await reserved.begin(async (tx) => {
		await tx.unsafe(
			`SET LOCAL statement_timeout = '${context.statementTimeout}'`,
		);
		if (relocatedArchive) {
			// Archive SQL already ran under its old filename. Move its ledger
			// entry in place to retain applied_at and free the version atomically.
			const moved = await tx.unsafe(
				`UPDATE "${context.safeSchema}".schema_migrations
				SET version = $1, filename = $2
				WHERE version = $3 AND filename = $4 AND checksum = $5
				RETURNING version`,
				[
					relocatedArchive.version,
					relocatedArchive.filename,
					migration.version,
					LEGACY_CHILD_ARCHIVE_FILENAME,
					relocatedArchive.checksum,
				],
			);
			if (moved.length !== 1) {
				throw new Error(
					"The legacy performer archive migration entry changed.",
				);
			}
		}
		if (executableSql.length > 0) {
			await tx.unsafe(executableSql);
		}
		await tx.unsafe(
			`INSERT INTO "${context.safeSchema}".schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)`,
			[migration.version, migration.filename, migration.checksum],
		);
	});
}

async function executeMigrationsOnConnection(
	reserved: Awaited<ReturnType<SQL["reserve"]>>,
	context: MigrationExecutionContext,
	migrations: MigrationFile[],
): Promise<MigrationRunResult> {
	await ensureLedgerTable(reserved, context.safeSchema);
	const ledger = await readAppliedLedger(reserved, context.safeSchema);
	if (context.bootstrapBaseSchema && ledger.size === 0) {
		await bootstrapEmptyOrgsSchema(reserved);
	}
	const applied: string[] = [];
	const skipped: string[] = [];

	for (const migration of migrations) {
		const existing = ledger.get(migration.version);
		const relocatedArchive = existing
			? findLegacyArchiveRepair(migrations, migration, existing, ledger)
			: undefined;
		if (existing && !relocatedArchive) {
			if (existing.checksum !== migration.checksum) {
				throw new Error(
					`Checksum mismatch for migration "${migration.filename}" (version ${migration.version}): expected ${existing.checksum}, got ${migration.checksum}.`,
				);
			}
			skipped.push(migration.filename);
			continue;
		}
		await applyPendingMigration(reserved, context, migration, relocatedArchive);
		if (relocatedArchive) {
			ledger.set(migration.version, migration);
			ledger.set(relocatedArchive.version, relocatedArchive);
		}
		applied.push(migration.filename);
	}

	return { applied, skipped };
}

export async function runMigrations(
	options: MigrationRunOptions = {},
): Promise<MigrationRunResult> {
	const databaseUrl = options.databaseUrl ?? resolveDatabaseUrl();
	const safeSchema = validateSchemaName(
		options.schema ?? (process.env.DB_SCHEMA || "orgs"),
	);
	const statementTimeout = resolveMigrationStatementTimeout(
		options.statementTimeout,
	);
	const migrationsDir = resolve(options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR);
	const migrations = discoverMigrations(migrationsDir);
	const bootstrapBaseSchema =
		safeSchema === "orgs" && migrationsDir === DEFAULT_MIGRATIONS_DIR;
	const lockKey = `schema_migrations:${safeSchema}`;
	const db = new SQL(databaseUrl);
	try {
		const reserved = await db.reserve();
		try {
			await reserved.unsafe(`SET statement_timeout = '${statementTimeout}'`);
			await reserved.unsafe("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
				lockKey,
			]);
			try {
				return await executeMigrationsOnConnection(
					reserved,
					{ bootstrapBaseSchema, safeSchema, statementTimeout },
					migrations,
				);
			} finally {
				await reserved.unsafe(
					"SELECT pg_advisory_unlock(hashtextextended($1, 0))",
					[lockKey],
				);
			}
		} finally {
			reserved.release();
		}
	} finally {
		await db.close();
	}
}

if (import.meta.main) {
	try {
		const result = await runMigrations();
		console.log(
			`Migrations complete: ${result.applied.length} applied, ${result.skipped.length} skipped.`,
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
