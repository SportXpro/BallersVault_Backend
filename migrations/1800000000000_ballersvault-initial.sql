-- Up Migration

-- BallersVault schema.
--
-- Two kinds of tables live here and they never blur:
--
--   chain_*   A mirror of the ballers-vault Soroban contract, written only by the indexer from
--             contract events. The contract is the source of truth for money and verification.
--   the rest  Off-chain records the contract only stores sha256 commitments of: private player
--             identity, documents (invoices, consent, evidence) and public descriptive text.
--
-- On-chain ids are u64 and stored as NUMERIC(20,0); token amounts are i128 stroops stored as
-- NUMERIC(39,0). Neither ever passes through a float.
--
-- This migration only creates. It never drops or rewrites anything, so running it against a
-- database that holds other data cannot destroy that data.

CREATE TABLE bv_users (
  address        text PRIMARY KEY,
  display_name   text,
  organization   text,
  -- Private contact detail. Never returned by a public endpoint.
  email          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------
-- Off-chain: players. Identity is private; only `profile_hash` reaches the chain.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE players (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  academy_address       text NOT NULL,
  -- Public-safe fields. For minors the API serves only `public_name` (first name + initial),
  -- an age band and the region; never a birth date, school, town or document.
  public_name           text NOT NULL,
  position              text NOT NULL,
  region                text NOT NULL,
  bio                   text NOT NULL DEFAULT '',
  -- Private identity, visible to the player's academy, verifiers and the admin only.
  legal_name            text NOT NULL,
  date_of_birth         date NOT NULL,
  is_minor              boolean NOT NULL,
  guardian_name         text,
  guardian_contact      text,
  guardian_relationship text,
  -- Random salt so the on-chain commitment cannot be brute-forced from guessable identity data.
  salt                  text NOT NULL,
  profile_hash          text NOT NULL UNIQUE,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT minor_has_guardian CHECK (
    NOT is_minor OR (guardian_name IS NOT NULL AND guardian_contact IS NOT NULL)
  )
);
CREATE INDEX players_academy ON players (academy_address);

-- ---------------------------------------------------------------------------------------------
-- Off-chain: documents and public commitments.
-- ---------------------------------------------------------------------------------------------

CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256        text NOT NULL,
  kind          text NOT NULL CHECK (kind IN (
                  'invoice', 'milestone_evidence', 'guardian_consent', 'identity', 'receipt', 'other')),
  uploaded_by   text NOT NULL,
  player_id     uuid REFERENCES players (id),
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    integer NOT NULL,
  storage_key   text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_sha256 ON documents (sha256);
CREATE INDEX documents_player ON documents (player_id);

-- Public descriptive text whose sha256 is committed on-chain (fund stories, request details,
-- dispute reasons, resolutions, milestone notes, role registrations).
CREATE TABLE commitments (
  hash        text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN (
                'fund_metadata', 'request_details', 'dispute_reason', 'resolution',
                'milestone_note', 'role_metadata')),
  author      text NOT NULL,
  body        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------------------------
-- Auth
-- ---------------------------------------------------------------------------------------------

-- SEP-10 challenges already exchanged for a token, so a captured signed challenge cannot be
-- replayed inside its validity window.
CREATE TABLE auth_used_challenges (
  tx_hash     text PRIMARY KEY,
  expires_at  timestamptz NOT NULL
);

-- One-time codes that pair the mobile app with a wallet-authenticated web session.
CREATE TABLE pairing_codes (
  code_hash   text PRIMARY KEY,
  address     text NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- ---------------------------------------------------------------------------------------------
-- Chain mirror (indexer-owned)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE indexer_state (
  id           smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cursor       text,
  last_ledger  bigint NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE chain_events (
  id               text PRIMARY KEY,
  ledger           bigint NOT NULL,
  ledger_closed_at timestamptz NOT NULL,
  tx_hash          text NOT NULL,
  name             text NOT NULL,
  topics           jsonb NOT NULL,
  data             jsonb NOT NULL
);
CREATE INDEX chain_events_ledger ON chain_events (ledger);

CREATE TABLE chain_config (
  id                   smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  admin                text,
  token                text,
  verifier_threshold   integer,
  dispute_window_secs  bigint,
  paused               boolean NOT NULL DEFAULT false
);

CREATE TABLE chain_roles (
  address        text PRIMARY KEY,
  role           text NOT NULL CHECK (role IN ('academy', 'supplier', 'verifier')),
  categories     integer NOT NULL,
  active         boolean NOT NULL,
  metadata_hash  text NOT NULL,
  updated_ledger bigint NOT NULL
);

CREATE TABLE chain_players (
  id              numeric(20,0) PRIMARY KEY,
  academy         text NOT NULL,
  profile_hash    text NOT NULL,
  is_minor        boolean NOT NULL,
  verified_by     text,
  has_consent     boolean NOT NULL DEFAULT false,
  updated_ledger  bigint NOT NULL
);
CREATE INDEX chain_players_profile_hash ON chain_players (profile_hash);

CREATE TABLE chain_funds (
  id              numeric(20,0) PRIMARY KEY,
  player_id       numeric(20,0) NOT NULL,
  academy         text NOT NULL,
  category        smallint NOT NULL,
  target          numeric(39,0) NOT NULL,
  raised          numeric(39,0) NOT NULL DEFAULT 0,
  committed       numeric(39,0) NOT NULL DEFAULT 0,
  released        numeric(39,0) NOT NULL DEFAULT 0,
  refunded        numeric(39,0) NOT NULL DEFAULT 0,
  status          smallint NOT NULL DEFAULT 0,
  metadata_hash   text NOT NULL,
  created_ledger  bigint NOT NULL,
  created_at      timestamptz NOT NULL
);
CREATE INDEX chain_funds_player ON chain_funds (player_id);

CREATE TABLE chain_contributions (
  fund_id       numeric(20,0) NOT NULL,
  sponsor       text NOT NULL,
  amount        numeric(39,0) NOT NULL DEFAULT 0,
  refunded      numeric(39,0) NOT NULL DEFAULT 0,
  -- First contribution ledger: releases before it are not credited to this sponsor's passport,
  -- mirroring the contract's passport cursor.
  first_ledger    bigint NOT NULL,
  -- RPC event ids sort in chain order, so this compares exactly even within one ledger.
  first_event_id  text NOT NULL,
  PRIMARY KEY (fund_id, sponsor)
);
CREATE INDEX chain_contributions_sponsor ON chain_contributions (sponsor);

CREATE TABLE chain_requests (
  id               numeric(20,0) PRIMARY KEY,
  fund_id          numeric(20,0) NOT NULL,
  academy          text NOT NULL,
  supplier         text NOT NULL,
  amount           numeric(39,0) NOT NULL,
  units            integer NOT NULL,
  details_hash     text NOT NULL,
  invoice_hash     text,
  approvals        integer NOT NULL DEFAULT 0,
  status           smallint NOT NULL,
  releasable_at    bigint NOT NULL DEFAULT 0,
  created_ledger   bigint NOT NULL,
  released_ledger  bigint,
  released_tx      text,
  released_event_id text
);
CREATE INDEX chain_requests_fund ON chain_requests (fund_id);
CREATE INDEX chain_requests_supplier ON chain_requests (supplier);

CREATE TABLE chain_approvals (
  request_id  numeric(20,0) NOT NULL,
  verifier    text NOT NULL,
  ledger      bigint NOT NULL,
  PRIMARY KEY (request_id, verifier)
);

CREATE TABLE chain_disputes (
  id               numeric(20,0) PRIMARY KEY,
  request_id       numeric(20,0) NOT NULL,
  opened_by        text NOT NULL,
  reason_hash      text NOT NULL,
  resolved         boolean NOT NULL DEFAULT false,
  upheld           boolean,
  resolution_hash  text,
  opened_ledger    bigint NOT NULL,
  resolved_ledger  bigint
);

CREATE TABLE chain_milestones (
  id              numeric(20,0) PRIMARY KEY,
  player_id       numeric(20,0) NOT NULL,
  academy         text NOT NULL,
  kind            smallint NOT NULL,
  evidence_hash   text NOT NULL,
  status          smallint NOT NULL DEFAULT 0,
  verifier        text,
  reason_hash     text,
  created_ledger  bigint NOT NULL,
  decided_ledger  bigint
);
CREATE INDEX chain_milestones_player ON chain_milestones (player_id);

-- Down Migration

DROP TABLE chain_milestones;
DROP TABLE chain_disputes;
DROP TABLE chain_approvals;
DROP TABLE chain_requests;
DROP TABLE chain_contributions;
DROP TABLE chain_funds;
DROP TABLE chain_players;
DROP TABLE chain_roles;
DROP TABLE chain_config;
DROP TABLE chain_events;
DROP TABLE indexer_state;
DROP TABLE pairing_codes;
DROP TABLE auth_used_challenges;
DROP TABLE commitments;
DROP TABLE documents;
DROP TABLE players;
DROP TABLE bv_users;
