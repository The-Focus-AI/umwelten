/**
 * Neon Postgres implementation of ExchangeStore.
 *
 * Uses @neondatabase/serverless for HTTP-based queries, same as
 * `mcp-serve/neon-store.ts` — no WebSocket, so it works from short-lived
 * request handlers without connection pooling.
 *
 * Money columns are BIGINT micro-dollars. Never NUMERIC, never floating point:
 * a Balance is a sum of these and an amount that cannot be represented exactly
 * is an amount somebody eventually argues about.
 */

import { neon } from "@neondatabase/serverless";
import { DEFAULT_PRICING } from "../types.js";
import type {
  Application,
  ConnectionEvent,
  DisconnectReason,
  Balance,
  BalanceOwnerKind,
  CapabilityName,
  Client,
  ClientInvitation,
  ClientOperator,
  ClientPayment,
  LedgerEntry,
  HeadroomSample,
  HeadroomMeta,
  Offer,
  OfferPricing,
  OperationName,
  PublishedOffer,
  RequestOutcome,
  RequestRecord,
  ServingMode,
  StoredFile,
  Supplier,
  SupplierKind,
  UsageUnitName,
  VideoJob,
} from "../types.js";
import type { ExchangeStore } from "./types.js";

type Row = Record<string, unknown>;

export class NeonStore implements ExchangeStore {
  private sql;

  constructor(databaseUrl: string) {
    this.sql = neon(databaseUrl);
  }

  async setup(): Promise<void> {
    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_supplier (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        granted_guarantees JSONB NOT NULL DEFAULT '[]'::jsonb,
        credential_hash TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        upstream_credential_env TEXT,
        kind TEXT NOT NULL DEFAULT 'vendor',
        enabled BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;

    // Same reason as the offer columns below: CREATE TABLE IF NOT EXISTS does
    // nothing to a database that already has the older shape. The default is
    // what makes this safe — every Supplier that predates dial-in is a vendor,
    // which is exactly what it was behaving as.
    await this.sql`
      ALTER TABLE exchange_supplier ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'vendor'
    `;

    // Looking a Supplier up by presented credential is on the hot path of
    // every publish.
    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_supplier_credential_hash_idx
        ON exchange_supplier (credential_hash)
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_offer (
        supplier_id TEXT NOT NULL REFERENCES exchange_supplier(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
        serving_mode TEXT NOT NULL,
        headroom JSONB NOT NULL DEFAULT '[]'::jsonb,
        headroom_meta JSONB,
        context_tokens INTEGER,
        quantization TEXT,
        enabled BOOLEAN NOT NULL DEFAULT true,
        published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (supplier_id, model)
      )
    `;

    // Added after the table shipped. `CREATE TABLE IF NOT EXISTS` is a no-op on
    // a database that already has the older shape, so the columns need saying
    // twice — harmless on a fresh database, necessary on an existing one.
    await this
      .sql`ALTER TABLE exchange_offer ADD COLUMN IF NOT EXISTS headroom_meta JSONB`;
    await this
      .sql`ALTER TABLE exchange_offer ADD COLUMN IF NOT EXISTS quantization TEXT`;
    await this.sql`ALTER TABLE exchange_offer ADD COLUMN IF NOT EXISTS admin_managed BOOLEAN NOT NULL DEFAULT false`;
    await this.sql`ALTER TABLE exchange_offer ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ`;
    await this.sql`ALTER TABLE exchange_offer ADD COLUMN IF NOT EXISTS max_output_tokens INTEGER`;

    // Pricing is a separate table on purpose: it is operator-owned and must
    // outlive the Offer it applies to, so that a re-probe — or a Model that
    // briefly disappears — does not silently reset an operator's prices.
    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_offer_pricing (
        supplier_id TEXT NOT NULL,
        model TEXT NOT NULL,
        wholesale_prompt_per_million BIGINT NOT NULL,
        wholesale_completion_per_million BIGINT NOT NULL,
        retail_prompt_per_million BIGINT NOT NULL,
        retail_completion_per_million BIGINT NOT NULL,
        operation_pricing JSONB NOT NULL DEFAULT '{}'::jsonb,
        PRIMARY KEY (supplier_id, model)
      )
    `;
    await this.sql`
      ALTER TABLE exchange_offer_pricing
        ADD COLUMN IF NOT EXISTS operation_pricing JSONB NOT NULL DEFAULT '{}'::jsonb
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_client (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        credit_limit_micro_dollars BIGINT
      )
    `;
    await this.sql`
      ALTER TABLE exchange_client
        ADD COLUMN IF NOT EXISTS credit_limit_micro_dollars BIGINT
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_client_operator (
        subject TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES exchange_client(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await this.sql`
      ALTER TABLE exchange_client_operator
        ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner'
    `;
    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_client_operator_client_idx
        ON exchange_client_operator (client_id)
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_client_invitation (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES exchange_client(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_by_subject TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL
      )
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_application (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES exchange_client(id) ON DELETE CASCADE,
        jwks_url TEXT NOT NULL,
        credential_hash TEXT,
        required_guarantees JSONB NOT NULL DEFAULT '[]'::jsonb,
        allowed_models JSONB,
        enabled BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;

    await this
      .sql`ALTER TABLE exchange_application ADD COLUMN IF NOT EXISTS credential_hash TEXT`;

    // Resolving an Application by presented credential is on the hot path of
    // every request from a static-credential caller.
    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_application_credential_hash_idx
        ON exchange_application (credential_hash)
    `;

    // Append-only. A usage record is never rewritten — a disputed charge has
    // to be traceable to the request that caused it.
    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_request (
        id TEXT PRIMARY KEY,
        application_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        model TEXT NOT NULL,
        operation TEXT NOT NULL DEFAULT 'chat',
        input_units BIGINT,
        output_units BIGINT,
        input_unit TEXT,
        output_unit TEXT,
        additional_input_units JSONB,
        prompt_tokens INTEGER NOT NULL,
        completion_tokens INTEGER NOT NULL,
        cost BIGINT NOT NULL,
        charge BIGINT NOT NULL,
        outcome TEXT NOT NULL DEFAULT 'completed',
        upstream_prompt_tokens INTEGER,
        upstream_completion_tokens INTEGER,
        started_at TIMESTAMPTZ NOT NULL,
        finished_at TIMESTAMPTZ NOT NULL
      )
    `;
    await this.sql`
      ALTER TABLE exchange_request
        ADD COLUMN IF NOT EXISTS operation TEXT NOT NULL DEFAULT 'chat',
        ADD COLUMN IF NOT EXISTS input_units BIGINT,
        ADD COLUMN IF NOT EXISTS output_units BIGINT,
        ADD COLUMN IF NOT EXISTS input_unit TEXT,
        ADD COLUMN IF NOT EXISTS output_unit TEXT
    `;
    await this.sql`
      ALTER TABLE exchange_request
        ADD COLUMN IF NOT EXISTS additional_input_units JSONB
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_file (
        id TEXT PRIMARY KEY,
        application_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        purpose TEXT NOT NULL,
        media_type TEXT NOT NULL,
        bytes BIGINT NOT NULL,
        data_base64 TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ
      )
    `;
    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_file_owner_idx
        ON exchange_file (application_id, subject, created_at)
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_video_job (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        application_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        model TEXT NOT NULL,
        supplier_id TEXT NOT NULL,
        status TEXT NOT NULL,
        request JSONB NOT NULL,
        input_file_id TEXT,
        output_file_id TEXT,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )
    `;
    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_video_job_status_idx
        ON exchange_video_job (status, updated_at)
    `;

    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_request_application_subject_idx
        ON exchange_request (application_id, subject)
    `;

    // Append-only: no row is ever updated, and a Balance is SUM(micro_dollars).
    // Storing a running total instead would make a disputed charge
    // unreconstructable and invite exactly the lost-update race this avoids.
    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_ledger_entry (
        id TEXT PRIMARY KEY,
        owner_kind TEXT NOT NULL,
        owner_key TEXT NOT NULL,
        micro_dollars BIGINT NOT NULL,
        request_id TEXT,
        reason TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;

    // Append-only. Connection history, never connection state: there is no
    // `connected` column, because a boolean written before a crash still reads
    // `connected` after the restart, and something would have to remember to
    // correct it. Rows about the past stay true (ADR 0023).
    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_connection_event (
        id TEXT PRIMARY KEY,
        supplier_id TEXT NOT NULL,
        event TEXT NOT NULL,
        reason TEXT,
        at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;

    // "Was thor up at 03:00" and "how often does it flap" are both per-supplier
    // scans over time.
    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_connection_event_supplier_idx
        ON exchange_connection_event (supplier_id, at)
    `;

    await this.sql`
      CREATE INDEX IF NOT EXISTS exchange_ledger_owner_idx
        ON exchange_ledger_entry (owner_kind, owner_key)
    `;

    await this.sql`
      CREATE TABLE IF NOT EXISTS exchange_client_payment (
        provider TEXT NOT NULL,
        event_id TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES exchange_client(id),
        micro_dollars BIGINT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (provider, event_id)
      )
    `;
  }

  // ── Connections ───────────────────────────────────────────────────

  async appendConnectionEvent(event: ConnectionEvent): Promise<void> {
    await this.sql`
      INSERT INTO exchange_connection_event (id, supplier_id, event, reason, at)
      VALUES (${event.id}, ${event.supplierId}, ${event.event},
              ${event.reason ?? null}, ${event.at.toISOString()})
    `;
  }

  async listConnectionEvents(
    filter: { supplierId?: string } = {},
  ): Promise<ConnectionEvent[]> {
    const rows = (
      filter.supplierId
        ? await this.sql`
            SELECT * FROM exchange_connection_event
            WHERE supplier_id = ${filter.supplierId} ORDER BY at ASC
          `
        : await this
            .sql`SELECT * FROM exchange_connection_event ORDER BY at ASC`
    ) as Row[];

    return rows.map((row) => ({
      id: String(row.id),
      supplierId: String(row.supplier_id),
      event: String(row.event) as ConnectionEvent["event"],
      reason:
        row.reason === null || row.reason === undefined
          ? undefined
          : (String(row.reason) as DisconnectReason),
      at: new Date(row.at as string),
    }));
  }

  // ── Money ─────────────────────────────────────────────────────────

  async appendLedgerEntry(entry: LedgerEntry): Promise<Balance> {
    // Insert and re-sum in one statement. Reading the balance in a second
    // round trip would let two concurrent requests each see credit only one of
    // them had.
    const rows = (await this.sql`
      WITH inserted AS (
        INSERT INTO exchange_ledger_entry
          (id, owner_kind, owner_key, micro_dollars, request_id, reason, created_at)
        VALUES (
          ${entry.id}, ${entry.ownerKind}, ${entry.ownerKey}, ${entry.microDollars},
          ${entry.requestId ?? null}, ${entry.reason}, ${entry.createdAt.toISOString()}
        )
        RETURNING owner_kind, owner_key
      )
      SELECT COALESCE(SUM(l.micro_dollars), 0) AS balance
      FROM exchange_ledger_entry l
      JOIN inserted i ON i.owner_kind = l.owner_kind AND i.owner_key = l.owner_key
    `) as Row[];

    return {
      ownerKind: entry.ownerKind,
      ownerKey: entry.ownerKey,
      microDollars: Number(rows[0]?.balance ?? 0),
    };
  }

  async hasLedgerEntries(
    ownerKind: BalanceOwnerKind,
    ownerKey: string,
  ): Promise<boolean> {
    // LIMIT 1 rather than a count: this runs on the hot path of every request,
    // and the question is existence, not how many.
    const rows = (await this.sql`
      SELECT 1 FROM exchange_ledger_entry
      WHERE owner_kind = ${ownerKind} AND owner_key = ${ownerKey}
      LIMIT 1
    `) as Row[];
    return rows.length > 0;
  }

  async getBalance(
    ownerKind: BalanceOwnerKind,
    ownerKey: string,
  ): Promise<Balance> {
    const rows = (await this.sql`
      SELECT COALESCE(SUM(micro_dollars), 0) AS balance
      FROM exchange_ledger_entry
      WHERE owner_kind = ${ownerKind} AND owner_key = ${ownerKey}
    `) as Row[];
    return { ownerKind, ownerKey, microDollars: Number(rows[0]?.balance ?? 0) };
  }

  async listLedgerEntries(
    ownerKind: BalanceOwnerKind,
    ownerKey: string,
  ): Promise<LedgerEntry[]> {
    const rows = (await this.sql`
      SELECT * FROM exchange_ledger_entry
      WHERE owner_kind = ${ownerKind} AND owner_key = ${ownerKey}
      ORDER BY created_at, id
    `) as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      ownerKind: String(row.owner_kind) as BalanceOwnerKind,
      ownerKey: String(row.owner_key),
      microDollars: Number(row.micro_dollars),
      requestId: row.request_id === null ? undefined : String(row.request_id),
      reason: String(row.reason),
      createdAt: new Date(row.created_at as string),
    }));
  }

  async creditClientPayment(payment: ClientPayment) {
    const rows = (await this.sql`
      WITH accepted AS (
        INSERT INTO exchange_client_payment
          (provider, event_id, client_id, micro_dollars, created_at)
        VALUES (${payment.provider}, ${payment.eventId}, ${payment.clientId},
                ${payment.microDollars}, ${payment.createdAt.toISOString()})
        ON CONFLICT (provider, event_id) DO NOTHING
        RETURNING client_id
      ), credited AS (
        INSERT INTO exchange_ledger_entry
          (id, owner_kind, owner_key, micro_dollars, reason, created_at)
        SELECT ${`payment:${payment.provider}:${payment.eventId}`}, 'client', client_id,
               ${payment.microDollars}, ${`${payment.provider} payment`},
               ${payment.createdAt.toISOString()}
        FROM accepted
        RETURNING micro_dollars
      )
      SELECT
        COALESCE((SELECT SUM(micro_dollars) FROM exchange_ledger_entry
                  WHERE owner_kind = 'client' AND owner_key = ${payment.clientId}), 0)
          AS balance,
        EXISTS(SELECT 1 FROM credited) AS credited
    `) as Row[];
    return {
      balance: {
        ownerKind: "client" as const,
        ownerKey: payment.clientId,
        microDollars: Number(rows[0]?.balance ?? 0),
      },
      credited: Boolean(rows[0]?.credited),
    };
  }

  // ── Usage ─────────────────────────────────────────────────────────

  async recordRequest(record: RequestRecord): Promise<void> {
    await this.sql`
      INSERT INTO exchange_request
        (id, application_id, subject, supplier_id, model, operation,
         input_units, output_units, input_unit, output_unit,
         additional_input_units, prompt_tokens,
         completion_tokens, cost, charge, outcome, upstream_prompt_tokens,
         upstream_completion_tokens, started_at, finished_at)
      VALUES (
        ${record.id}, ${record.applicationId}, ${record.subject}, ${record.supplierId},
        ${record.model}, ${record.operation ?? "chat"},
        ${record.inputUnits ?? null}, ${record.outputUnits ?? null},
        ${record.inputUnit ?? null}, ${record.outputUnit ?? null},
        ${record.additionalInputUnits ? JSON.stringify(record.additionalInputUnits) : null}::jsonb,
        ${record.promptTokens}, ${record.completionTokens},
        ${record.cost}, ${record.charge}, ${record.outcome},
        ${record.upstreamPromptTokens ?? null}, ${record.upstreamCompletionTokens ?? null},
        ${record.startedAt.toISOString()}, ${record.finishedAt.toISOString()}
      )
    `;
  }

  async createFile(file: StoredFile): Promise<void> {
    await this.sql`
      INSERT INTO exchange_file
        (id, application_id, subject, purpose, media_type, bytes, data_base64,
         created_at, expires_at)
      VALUES (${file.id}, ${file.applicationId}, ${file.subject}, ${file.purpose},
              ${file.mediaType}, ${file.bytes}, ${file.dataBase64},
              ${file.createdAt.toISOString()}, ${file.expiresAt?.toISOString() ?? null})
    `;
  }

  async getFile(id: string): Promise<StoredFile | null> {
    const rows = (await this.sql`SELECT * FROM exchange_file WHERE id = ${id}`) as Row[];
    return rows[0] ? toStoredFile(rows[0]) : null;
  }

  async deleteFile(id: string): Promise<void> {
    await this.sql`DELETE FROM exchange_file WHERE id = ${id}`;
  }

  async createVideoJob(job: VideoJob): Promise<void> {
    await this.sql`
      INSERT INTO exchange_video_job
        (id, request_id, application_id, subject, model, supplier_id, status,
         request, input_file_id, output_file_id, error, created_at, updated_at)
      VALUES (${job.id}, ${job.requestId}, ${job.applicationId}, ${job.subject},
              ${job.model}, ${job.supplierId}, ${job.status},
              ${JSON.stringify(job.request)}::jsonb, ${job.inputFileId ?? null},
              ${job.outputFileId ?? null}, ${job.error ?? null},
              ${job.createdAt.toISOString()}, ${job.updatedAt.toISOString()})
    `;
  }

  async getVideoJob(id: string): Promise<VideoJob | null> {
    const rows = (await this.sql`SELECT * FROM exchange_video_job WHERE id = ${id}`) as Row[];
    return rows[0] ? toVideoJob(rows[0]) : null;
  }

  async listVideoJobs(statuses?: VideoJob["status"][]): Promise<VideoJob[]> {
    const rows = (await this.sql`
      SELECT * FROM exchange_video_job
      WHERE (${statuses ? JSON.stringify(statuses) : null}::jsonb IS NULL
        OR status IN (SELECT jsonb_array_elements_text(${statuses ? JSON.stringify(statuses) : "[]"}::jsonb)))
      ORDER BY created_at
    `) as Row[];
    return rows.map(toVideoJob);
  }

  async updateVideoJob(
    id: string,
    update: Pick<VideoJob, "status" | "updatedAt"> &
      Partial<Pick<VideoJob, "outputFileId" | "error">>,
  ): Promise<void> {
    await this.sql`
      UPDATE exchange_video_job
      SET status = ${update.status}, updated_at = ${update.updatedAt.toISOString()},
          output_file_id = COALESCE(${update.outputFileId ?? null}, output_file_id),
          error = ${update.error ?? null}
      WHERE id = ${id}
    `;
  }

  async listRequests(
    filter: { applicationId?: string; subject?: string } = {},
  ): Promise<RequestRecord[]> {
    const rows = (await this.sql`
      SELECT * FROM exchange_request
      WHERE (${filter.applicationId ?? null}::text IS NULL
             OR application_id = ${filter.applicationId ?? null})
        AND (${filter.subject ?? null}::text IS NULL OR subject = ${filter.subject ?? null})
      ORDER BY started_at
    `) as Row[];
    return rows.map(toRequestRecord);
  }

  // ── Demand ────────────────────────────────────────────────────────

  async createClient(client: Client): Promise<void> {
    await this.sql`
      INSERT INTO exchange_client (id, name, credit_limit_micro_dollars)
      VALUES (${client.id}, ${client.name}, ${client.creditLimitMicroDollars ?? null})
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        credit_limit_micro_dollars = EXCLUDED.credit_limit_micro_dollars
    `;
  }

  async getClient(id: string): Promise<Client | null> {
    const rows = (await this
      .sql`SELECT * FROM exchange_client WHERE id = ${id}`) as Row[];
    return rows[0]
      ? {
          id: String(rows[0].id),
          name: String(rows[0].name),
          creditLimitMicroDollars:
            rows[0].credit_limit_micro_dollars === null
              ? undefined
              : Number(rows[0].credit_limit_micro_dollars),
        }
      : null;
  }

  async linkClientOperator(operator: ClientOperator): Promise<void> {
    await this.sql`
      INSERT INTO exchange_client_operator (subject, client_id, role, created_at)
      VALUES (${operator.subject}, ${operator.clientId}, ${operator.role}, ${operator.createdAt.toISOString()})
      ON CONFLICT (subject) DO NOTHING
    `;
  }

  async getClientOperator(subject: string): Promise<ClientOperator | null> {
    const rows = (await this.sql`
      SELECT * FROM exchange_client_operator WHERE subject = ${subject}
    `) as Row[];
    return rows[0]
      ? {
          subject: String(rows[0].subject),
          clientId: String(rows[0].client_id),
          role: String(rows[0].role) as ClientOperator["role"],
          createdAt: new Date(String(rows[0].created_at)),
        }
      : null;
  }

  async listClientOperators(clientId: string): Promise<ClientOperator[]> {
    const rows = (await this.sql`
      SELECT * FROM exchange_client_operator
      WHERE client_id = ${clientId} ORDER BY created_at, subject
    `) as Row[];
    return rows.map((row) => ({
      subject: String(row.subject),
      clientId: String(row.client_id),
      role: String(row.role) as ClientOperator["role"],
      createdAt: new Date(String(row.created_at)),
    }));
  }

  async unlinkClientOperator(subject: string): Promise<void> {
    await this.sql`
      DELETE FROM exchange_client_operator
      WHERE subject = ${subject} AND role <> 'owner'
    `;
  }

  async createClientInvitation(invitation: ClientInvitation): Promise<void> {
    await this.sql`
      INSERT INTO exchange_client_invitation
        (id, client_id, token_hash, created_by_subject, created_at, expires_at)
      VALUES (${invitation.id}, ${invitation.clientId}, ${invitation.tokenHash},
              ${invitation.createdBySubject}, ${invitation.createdAt.toISOString()},
              ${invitation.expiresAt.toISOString()})
    `;
  }

  async listClientInvitations(clientId: string): Promise<ClientInvitation[]> {
    const rows = (await this.sql`
      SELECT * FROM exchange_client_invitation
      WHERE client_id = ${clientId} ORDER BY created_at
    `) as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      clientId: String(row.client_id),
      tokenHash: String(row.token_hash),
      createdBySubject: String(row.created_by_subject),
      createdAt: new Date(String(row.created_at)),
      expiresAt: new Date(String(row.expires_at)),
    }));
  }

  async acceptClientInvitation(
    tokenHash: string,
    subject: string,
    now: Date,
  ): Promise<ClientOperator | null> {
    const rows = (await this.sql`
      WITH claimed AS (
        DELETE FROM exchange_client_invitation
        WHERE token_hash = ${tokenHash} AND expires_at > ${now.toISOString()}
          AND NOT EXISTS (
            SELECT 1 FROM exchange_client_operator WHERE subject = ${subject}
          )
        RETURNING client_id
      ), linked AS (
        INSERT INTO exchange_client_operator (subject, client_id, role, created_at)
        SELECT ${subject}, client_id, 'member', ${now.toISOString()} FROM claimed
        ON CONFLICT (subject) DO NOTHING
        RETURNING *
      )
      SELECT * FROM linked
    `) as Row[];
    return rows[0]
      ? {
          subject: String(rows[0].subject),
          clientId: String(rows[0].client_id),
          role: "member",
          createdAt: new Date(String(rows[0].created_at)),
        }
      : null;
  }

  async createApplication(application: Application): Promise<void> {
    await this.sql`
      INSERT INTO exchange_application
        (id, client_id, jwks_url, credential_hash, required_guarantees, allowed_models,
         enabled, created_at)
      VALUES (
        ${application.id}, ${application.clientId}, ${application.jwksUrl},
        ${application.credentialHash ?? null},
        ${JSON.stringify(application.requiredGuarantees)}::jsonb,
        ${application.allowedModels ? JSON.stringify(application.allowedModels) : null}::jsonb,
        ${application.enabled}, ${application.createdAt.toISOString()}
      )
      ON CONFLICT (id) DO UPDATE SET
        client_id = EXCLUDED.client_id,
        jwks_url = EXCLUDED.jwks_url,
        credential_hash = EXCLUDED.credential_hash,
        required_guarantees = EXCLUDED.required_guarantees,
        allowed_models = EXCLUDED.allowed_models,
        enabled = EXCLUDED.enabled
    `;
  }

  async getApplication(id: string): Promise<Application | null> {
    const rows = (await this
      .sql`SELECT * FROM exchange_application WHERE id = ${id}`) as Row[];
    return rows[0] ? toApplication(rows[0]) : null;
  }

  async getApplicationByCredentialHash(
    hash: string,
  ): Promise<Application | null> {
    // An empty hash must never match a row with a NULL credential.
    if (!hash) return null;
    const rows = (await this.sql`
      SELECT * FROM exchange_application WHERE credential_hash = ${hash}
    `) as Row[];
    return rows[0] ? toApplication(rows[0]) : null;
  }

  async listApplications(): Promise<Application[]> {
    const rows = (await this
      .sql`SELECT * FROM exchange_application ORDER BY id`) as Row[];
    return rows.map(toApplication);
  }

  async setApplicationEnabled(id: string, enabled: boolean): Promise<void> {
    await this
      .sql`UPDATE exchange_application SET enabled = ${enabled} WHERE id = ${id}`;
  }

  async setApplicationCredentialHash(id: string, hash?: string): Promise<void> {
    await this.sql`
      UPDATE exchange_application SET credential_hash = ${hash ?? null}
      WHERE id = ${id}
    `;
  }

  // ── Suppliers ─────────────────────────────────────────────────────

  async createSupplier(supplier: Supplier): Promise<void> {
    await this.sql`
      INSERT INTO exchange_supplier
        (id, display_name, granted_guarantees, credential_hash, base_url,
         upstream_credential_env, kind, enabled, created_at)
      VALUES (
        ${supplier.id}, ${supplier.displayName},
        ${JSON.stringify(supplier.grantedGuarantees)}::jsonb,
        ${supplier.credentialHash}, ${supplier.baseUrl},
        ${supplier.upstreamCredentialEnv ?? null},
        ${supplier.kind},
        ${supplier.enabled}, ${supplier.createdAt.toISOString()}
      )
      ON CONFLICT (id) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        granted_guarantees = EXCLUDED.granted_guarantees,
        credential_hash = EXCLUDED.credential_hash,
        base_url = EXCLUDED.base_url,
        upstream_credential_env = EXCLUDED.upstream_credential_env,
        kind = EXCLUDED.kind,
        enabled = EXCLUDED.enabled
    `;
  }

  async getSupplier(id: string): Promise<Supplier | null> {
    const rows = (await this.sql`
      SELECT * FROM exchange_supplier WHERE id = ${id}
    `) as Row[];
    return rows[0] ? toSupplier(rows[0]) : null;
  }

  async getSupplierByCredentialHash(hash: string): Promise<Supplier | null> {
    const rows = (await this.sql`
      SELECT * FROM exchange_supplier WHERE credential_hash = ${hash}
    `) as Row[];
    return rows[0] ? toSupplier(rows[0]) : null;
  }

  async listSuppliers(): Promise<Supplier[]> {
    const rows = (await this.sql`
      SELECT * FROM exchange_supplier ORDER BY id
    `) as Row[];
    return rows.map(toSupplier);
  }

  async setSupplierEnabled(id: string, enabled: boolean): Promise<void> {
    await this
      .sql`UPDATE exchange_supplier SET enabled = ${enabled} WHERE id = ${id}`;
  }

  // ── Offers ────────────────────────────────────────────────────────

  async replaceOffers(
    supplierId: string,
    published: PublishedOffer[],
  ): Promise<void> {
    // Serialize publishers and admin saves on the supplier row. All statements
    // commit together, so readers never observe a partially replaced catalogue.
    await this.sql.transaction([
      this.sql`SELECT id FROM exchange_supplier WHERE id = ${supplierId} FOR UPDATE`,
      this.sql`DELETE FROM exchange_offer WHERE supplier_id = ${supplierId} AND NOT admin_managed`,
      ...published.map((offer) => this.sql`
        INSERT INTO exchange_offer
          (supplier_id, model, capabilities, serving_mode, headroom, headroom_meta,
           context_tokens, max_output_tokens, quantization, enabled)
        VALUES (
          ${supplierId}, ${offer.model},
          ${JSON.stringify(offer.capabilities)}::jsonb,
          ${offer.servingMode},
          ${JSON.stringify(offer.headroom ?? [])}::jsonb,
          ${offer.headroomMeta ? JSON.stringify(offer.headroomMeta) : null}::jsonb,
          ${offer.contextTokens ?? null}, ${offer.maxOutputTokens ?? null},
          ${offer.quantization ?? null}, true
        )
        ON CONFLICT (supplier_id, model) DO NOTHING
      `),
    ]);
  }

  async saveAdminOffer(supplierId: string, offer: PublishedOffer, pricing: OfferPricing,
    enabled: boolean, verifiedAt: Date): Promise<void> {
    await this.sql.transaction([
      this.sql`SELECT id FROM exchange_supplier WHERE id = ${supplierId} FOR UPDATE`,
      this.sql`
        INSERT INTO exchange_offer
          (supplier_id, model, capabilities, serving_mode, enabled, admin_managed, verified_at, published_at,
           context_tokens, max_output_tokens)
        VALUES (${supplierId}, ${offer.model}, ${JSON.stringify(offer.capabilities)}::jsonb,
          ${offer.servingMode}, ${enabled}, true, ${verifiedAt.toISOString()}, ${verifiedAt.toISOString()},
          ${offer.contextTokens ?? null}, ${offer.maxOutputTokens ?? null})
        ON CONFLICT (supplier_id, model) DO UPDATE SET
          capabilities = EXCLUDED.capabilities, serving_mode = EXCLUDED.serving_mode,
          enabled = EXCLUDED.enabled, admin_managed = true,
          verified_at = EXCLUDED.verified_at, published_at = EXCLUDED.published_at,
          headroom = '[]'::jsonb, headroom_meta = NULL, quantization = NULL,
          context_tokens = EXCLUDED.context_tokens, max_output_tokens = EXCLUDED.max_output_tokens
      `,
      this.sql`
        INSERT INTO exchange_offer_pricing
          (supplier_id, model, wholesale_prompt_per_million, wholesale_completion_per_million,
           retail_prompt_per_million, retail_completion_per_million, operation_pricing)
        VALUES (${supplierId}, ${offer.model}, ${pricing.wholesalePromptPerMillion},
          ${pricing.wholesaleCompletionPerMillion}, ${pricing.retailPromptPerMillion},
          ${pricing.retailCompletionPerMillion}, ${JSON.stringify(pricing.operationPricing ?? {})}::jsonb)
        ON CONFLICT (supplier_id, model) DO UPDATE SET
          wholesale_prompt_per_million = EXCLUDED.wholesale_prompt_per_million,
          wholesale_completion_per_million = EXCLUDED.wholesale_completion_per_million,
          retail_prompt_per_million = EXCLUDED.retail_prompt_per_million,
          retail_completion_per_million = EXCLUDED.retail_completion_per_million,
          operation_pricing = EXCLUDED.operation_pricing
      `,
    ]);
  }

  async listOffersBySupplier(supplierId: string): Promise<Offer[]> {
    const rows = (await this.sql`
      SELECT o.*, s.granted_guarantees, s.kind, p.wholesale_prompt_per_million, p.wholesale_completion_per_million,
             p.retail_prompt_per_million, p.retail_completion_per_million,
             p.operation_pricing
      FROM exchange_offer o
      JOIN exchange_supplier s ON s.id = o.supplier_id
      LEFT JOIN exchange_offer_pricing p
        ON p.supplier_id = o.supplier_id AND p.model = o.model
      WHERE o.supplier_id = ${supplierId}
      ORDER BY o.model
    `) as Row[];
    return rows.map(toOffer);
  }

  async listOffers(): Promise<Offer[]> {
    const rows = (await this.sql`
      SELECT o.*, s.granted_guarantees, s.kind, p.wholesale_prompt_per_million, p.wholesale_completion_per_million,
             p.retail_prompt_per_million, p.retail_completion_per_million,
             p.operation_pricing
      FROM exchange_offer o
      JOIN exchange_supplier s ON s.id = o.supplier_id
      LEFT JOIN exchange_offer_pricing p
        ON p.supplier_id = o.supplier_id AND p.model = o.model
      WHERE s.enabled = true
      ORDER BY o.supplier_id, o.model
    `) as Row[];
    return rows.map(toOffer);
  }

  async getOffer(supplierId: string, model: string): Promise<Offer | null> {
    const rows = (await this.sql`
      SELECT o.*, s.granted_guarantees, s.kind, p.wholesale_prompt_per_million, p.wholesale_completion_per_million,
             p.retail_prompt_per_million, p.retail_completion_per_million,
             p.operation_pricing
      FROM exchange_offer o
      JOIN exchange_supplier s ON s.id = o.supplier_id
      LEFT JOIN exchange_offer_pricing p
        ON p.supplier_id = o.supplier_id AND p.model = o.model
      WHERE o.supplier_id = ${supplierId} AND o.model = ${model}
    `) as Row[];
    return rows[0] ? toOffer(rows[0]) : null;
  }

  async setOfferEnabled(
    supplierId: string,
    model: string,
    enabled: boolean,
  ): Promise<void> {
    await this.sql`
      UPDATE exchange_offer SET enabled = ${enabled}
      WHERE supplier_id = ${supplierId} AND model = ${model}
    `;
  }

  async setOfferPricing(
    supplierId: string,
    model: string,
    pricing: OfferPricing,
  ): Promise<void> {
    await this.sql`
      INSERT INTO exchange_offer_pricing
        (supplier_id, model, wholesale_prompt_per_million, wholesale_completion_per_million,
         retail_prompt_per_million, retail_completion_per_million, operation_pricing)
      VALUES (
        ${supplierId}, ${model},
        ${pricing.wholesalePromptPerMillion}, ${pricing.wholesaleCompletionPerMillion},
        ${pricing.retailPromptPerMillion}, ${pricing.retailCompletionPerMillion},
        ${JSON.stringify(pricing.operationPricing ?? {})}::jsonb
      )
      ON CONFLICT (supplier_id, model) DO UPDATE SET
        wholesale_prompt_per_million = EXCLUDED.wholesale_prompt_per_million,
        wholesale_completion_per_million = EXCLUDED.wholesale_completion_per_million,
        retail_prompt_per_million = EXCLUDED.retail_prompt_per_million,
        retail_completion_per_million = EXCLUDED.retail_completion_per_million,
        operation_pricing = CASE
          WHEN ${pricing.operationPricing === undefined}
            THEN exchange_offer_pricing.operation_pricing
          ELSE EXCLUDED.operation_pricing
        END
    `;
  }
}

// ── Row mapping ─────────────────────────────────────────────────────

function toRequestRecord(row: Row): RequestRecord {
  return {
    id: String(row.id),
    applicationId: String(row.application_id),
    subject: String(row.subject),
    supplierId: String(row.supplier_id),
    model: String(row.model),
    operation: (row.operation as OperationName | null) ?? "chat",
    inputUnits: row.input_units === null ? undefined : Number(row.input_units),
    outputUnits: row.output_units === null ? undefined : Number(row.output_units),
    inputUnit: (row.input_unit as UsageUnitName | null) ?? undefined,
    outputUnit: (row.output_unit as UsageUnitName | null) ?? undefined,
    additionalInputUnits:
      (row.additional_input_units as RequestRecord["additionalInputUnits"] | null) ??
      undefined,
    promptTokens: Number(row.prompt_tokens),
    completionTokens: Number(row.completion_tokens),
    cost: Number(row.cost),
    charge: Number(row.charge),
    outcome: String(row.outcome) as RequestOutcome,
    upstreamPromptTokens:
      row.upstream_prompt_tokens === null
        ? undefined
        : Number(row.upstream_prompt_tokens),
    upstreamCompletionTokens:
      row.upstream_completion_tokens === null
        ? undefined
        : Number(row.upstream_completion_tokens),
    startedAt: new Date(row.started_at as string),
    finishedAt: new Date(row.finished_at as string),
  };
}

function toStoredFile(row: Row): StoredFile {
  return {
    id: String(row.id),
    applicationId: String(row.application_id),
    subject: String(row.subject),
    purpose: String(row.purpose) as StoredFile["purpose"],
    mediaType: String(row.media_type),
    bytes: Number(row.bytes),
    dataBase64: String(row.data_base64),
    createdAt: new Date(row.created_at as string),
    expiresAt: row.expires_at ? new Date(row.expires_at as string) : undefined,
  };
}

function toVideoJob(row: Row): VideoJob {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    applicationId: String(row.application_id),
    subject: String(row.subject),
    model: String(row.model),
    supplierId: String(row.supplier_id),
    status: String(row.status) as VideoJob["status"],
    request: row.request as Record<string, unknown>,
    inputFileId: row.input_file_id ? String(row.input_file_id) : undefined,
    outputFileId: row.output_file_id ? String(row.output_file_id) : undefined,
    error: row.error ? String(row.error) : undefined,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function toApplication(row: Row): Application {
  return {
    id: String(row.id),
    clientId: String(row.client_id),
    jwksUrl: String(row.jwks_url),
    credentialHash:
      row.credential_hash === null ? undefined : String(row.credential_hash),
    requiredGuarantees: (row.required_guarantees as string[]) ?? [],
    allowedModels: (row.allowed_models as string[] | null) ?? undefined,
    enabled: Boolean(row.enabled),
    createdAt: new Date(row.created_at as string),
  };
}

function toSupplier(row: Row): Supplier {
  return {
    id: String(row.id),
    displayName: String(row.display_name),
    grantedGuarantees: (row.granted_guarantees as string[]) ?? [],
    credentialHash: String(row.credential_hash),
    baseUrl: String(row.base_url ?? ""),
    kind: (row.kind as SupplierKind) ?? "vendor",
    upstreamCredentialEnv:
      row.upstream_credential_env === null ||
      row.upstream_credential_env === undefined
        ? undefined
        : String(row.upstream_credential_env),
    enabled: Boolean(row.enabled),
    createdAt: new Date(row.created_at as string),
  };
}

/**
 * BIGINT comes back from the driver as a string. Number is safe here — micro-
 * dollar prices per million tokens are far below 2^53 — but a Balance sum is
 * not, so whatever adds those up must not reuse this.
 */
function money(value: unknown, fallback: number): number {
  return value === null || value === undefined ? fallback : Number(value);
}

function toOffer(row: Row): Offer {
  return {
    adminManaged: Boolean(row.admin_managed),
    verifiedAt: row.verified_at ? new Date(row.verified_at as string) : undefined,
    supplierId: String(row.supplier_id),
    // Comes from the supplier join, exactly as `guarantees` does.
    supplierKind: (row.kind as SupplierKind) ?? "vendor",
    model: String(row.model),
    capabilities: (row.capabilities as CapabilityName[]) ?? [],
    guarantees: (row.granted_guarantees as string[]) ?? [],
    servingMode: String(row.serving_mode) as ServingMode,
    headroom: (row.headroom as HeadroomSample[]) ?? [],
    headroomMeta: (row.headroom_meta as HeadroomMeta | null) ?? undefined,
    contextTokens:
      row.context_tokens === null ? undefined : Number(row.context_tokens),
    maxOutputTokens:
      row.max_output_tokens === null || row.max_output_tokens === undefined
        ? undefined
        : Number(row.max_output_tokens),
    quantization:
      row.quantization === null ? undefined : String(row.quantization),
    wholesalePromptPerMillion: money(
      row.wholesale_prompt_per_million,
      DEFAULT_PRICING.wholesalePromptPerMillion,
    ),
    wholesaleCompletionPerMillion: money(
      row.wholesale_completion_per_million,
      DEFAULT_PRICING.wholesaleCompletionPerMillion,
    ),
    retailPromptPerMillion: money(
      row.retail_prompt_per_million,
      DEFAULT_PRICING.retailPromptPerMillion,
    ),
    retailCompletionPerMillion: money(
      row.retail_completion_per_million,
      DEFAULT_PRICING.retailCompletionPerMillion,
    ),
    operationPricing:
      (row.operation_pricing as Offer["operationPricing"] | null) ?? undefined,
    enabled: Boolean(row.enabled),
    publishedAt: new Date(row.published_at as string),
  };
}
