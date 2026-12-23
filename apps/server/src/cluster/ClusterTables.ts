import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The fork must not claim a number in upstream's migration ledger. Older releases
// ignore these tables and can still open a database after a rollback.
export const ensure = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // The trust clusters this environment is in. `root_secret_name` is set only on the
  // environment that created the cluster and holds its creating key.
  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_memberships (
      cluster_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_secret_name TEXT,
      seeds_json TEXT NOT NULL,
      advertise_json TEXT,
      offer_access TEXT NOT NULL,
      managed INTEGER NOT NULL DEFAULT 0,
      shared_from TEXT,
      allow_serve INTEGER NOT NULL DEFAULT 1,
      allow_reach INTEGER NOT NULL DEFAULT 1,
      allow_admit INTEGER NOT NULL DEFAULT 1,
      route_seq INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL,
      last_synced_at TEXT
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_records (
      cluster_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      record TEXT NOT NULL,
      PRIMARY KEY (cluster_id, record_id)
    )
  `;

  // Invitations this environment redeems. Only a hash of each secret is kept.
  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_invites (
      invite_id TEXT PRIMARY KEY,
      cluster_id TEXT NOT NULL,
      secret_hash TEXT NOT NULL UNIQUE,
      kind TEXT,
      serve INTEGER NOT NULL,
      reach INTEGER NOT NULL,
      admit INTEGER NOT NULL,
      access TEXT NOT NULL,
      label TEXT,
      uses_left INTEGER,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  // What members were given here, so it ends when their membership does. `ref` is a link's
  // session id, or the proof key a client's pairing was bound to.
  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_issued_access (
      cluster_id TEXT NOT NULL,
      member_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      pairing_link_id TEXT,
      link_access TEXT,
      issued_at TEXT NOT NULL,
      PRIMARY KEY (cluster_id, member_key, kind, ref)
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_request_nonces (
      jti TEXT PRIMARY KEY,
      seen_at INTEGER NOT NULL
    )
  `;

  // Each member's latest status report, as it last sent one. Informational only.
  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_member_reports (
      cluster_id TEXT NOT NULL,
      member_key TEXT NOT NULL,
      heard_at INTEGER NOT NULL,
      report_json TEXT NOT NULL,
      PRIMARY KEY (cluster_id, member_key)
    )
  `;

  // Links a cluster keeps. A link whose token is no longer the one named here was made again
  // by hand and is left alone.
  yield* sql`
    CREATE TABLE IF NOT EXISTS cluster_peer_links (
      environment_id TEXT PRIMARY KEY,
      cluster_id TEXT NOT NULL,
      secret_name TEXT NOT NULL,
      offered_access TEXT NOT NULL
    )
  `;
});
