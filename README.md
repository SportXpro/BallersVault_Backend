# BallersVault Backend

_Fund the journey. Verify the progress. Never own the player._

The API and chain indexer for **BallersVault**, a proof-of-impact sponsorship protocol for young footballers on Stellar. The Soroban contract (`BallersVault_Contract`) is the source of truth for money and verification. This service holds what must **not** go on-chain and makes the on-chain state easy to read:

- **Private player records**: legal name, birth date and guardian details. The contract stores only a salted sha256 commitment (`profile_hash`). Public views of players under 18 show only a first name, initial, age band and region.
- **Documents**: invoices, guardian consent forms and progress evidence. Each document's sha256 is what the contract stores. Downloads are limited to the parties who must review them.
- **Commitments**: public text (fund stories, request details, dispute reasons, resolutions, role registrations) whose hash is on-chain, so anyone can check it.
- **Indexer**: polls Soroban RPC `getEvents` for the contract's `bv` events and mirrors roles, players, funds, contributions, requests, approvals, disputes and milestones into Postgres. Each page of events is applied idempotently, in one transaction with the cursor.
- **Auth**: SEP-10 wallet sign-in issues an HS256 session token. A one-time pairing code signs in the mobile app. Roles are read from the on-chain mirror on every request, so a revoked role stops working immediately.

The backend never signs contract transactions and holds no funds. Its only key is the SEP-10 challenge-signing key.

## Stack

Node 22 · TypeScript · Fastify 5 · PostgreSQL (`pg`, SQL migrations via node-pg-migrate) · `@stellar/stellar-sdk` (SEP-10) · pino · Vitest with embedded PostgreSQL (PGlite).

## Run locally

```bash
npm ci
cp .env.example .env              # fill JWT_SECRET and SEP10_SIGNING_SECRET (commands are in the file)
docker compose up -d              # Postgres on 127.0.0.1:5433
npm run migrate:up                # creates the BallersVault tables (bv_migrations)
npm run dev                       # http://127.0.0.1:8080
```

Set `CONTRACT_ID` (and ideally `INDEXER_START_LEDGER`) once the contract is deployed. The indexer is enabled automatically when a contract id is set. Without one, the API runs with an empty chain mirror.

**Use a dedicated database.** The migration only creates tables. It never drops or rewrites anything and uses its own `bv_migrations` table, so it won't touch data that belonged to the previous application. Don't point it at that old database anyway: keep it until its retirement has been decided.

## API

Amounts are i128 stroop strings (USDC has 7 decimals). On-chain ids are decimal strings.

| Method & path                                                                                   | Who                                                                           | Purpose                                                                                               |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /health`, `GET /config`, `GET /stats`                                                      | public                                                                        | Liveness and indexer position; network/contract config; headline totals                               |
| `GET /auth/challenge?account=G…` → `POST /auth/token`                                           | public                                                                        | SEP-10 sign-in (a challenge can be used once)                                                         |
| `POST /auth/pairing-codes` → `POST /auth/pair`                                                  | web session → device                                                          | Mobile pairing (8-character code, 5 minutes, single use)                                              |
| `GET /me`, `PUT /me/profile`                                                                    | signed in                                                                     | Address, on-chain role, display name                                                                  |
| `GET /players`, `GET /players/:id`                                                              | public                                                                        | Verified players (redacted), their funds and verified milestones                                      |
| `POST /players`, `PATCH /players/:id`                                                           | academy                                                                       | Private record. Returns `profileHash` and `isMinor` for `register_player`; guardian required under 18 |
| `GET /players/:id/private`                                                                      | player's academy, verifiers, admin                                            | Full record and documents                                                                             |
| `POST /documents` (multipart `kind`, `playerId?`, `file`)                                       | academy / supplier by kind                                                    | Private upload (PDF/JPEG/PNG/WebP/HEIC, ≤10 MB). Returns `sha256`                                     |
| `GET /documents?sha256=`, `GET /documents/:id`, `GET /documents/:id/file`                       | uploader, admin, verifiers, player's academy, requesting academy for invoices | Access-controlled documents                                                                           |
| `POST /commitments/:kind`, `GET /commitments/:hash`                                             | role per kind / public                                                        | Public text behind on-chain hashes                                                                    |
| `GET /funds`, `GET /funds/:id`                                                                  | public                                                                        | Fund totals, sponsors, requests                                                                       |
| `GET /requests`, `GET /requests/:id`                                                            | public                                                                        | Requests with approvals and disputes                                                                  |
| `GET /milestones`, `GET /disputes`, `GET /activity`, `GET /directory`                           | public                                                                        | Progress, disputes, the transparent event log, registered participants                                |
| `GET /passports/:address`                                                                       | public                                                                        | Sponsor Impact Passport and verified receipts                                                         |
| `GET /academy/overview`, `GET /verifier/queue`, `GET /supplier/requests`, `GET /admin/overview` | that role                                                                     | Work queues                                                                                           |

Errors are JSON: `{ "error": "<code>", "message": "<human text>" }`.

## Data model

`migrations/1800000000000_ballersvault-initial.sql` defines two kinds of table:

- **Off-chain:** `bv_users`, `players`, `documents`, `commitments`, `auth_used_challenges`, `pairing_codes`.
- **Chain mirror (indexer-owned):** `chain_config`, `chain_roles`, `chain_players`, `chain_funds`, `chain_contributions`, `chain_requests`, `chain_approvals`, `chain_disputes`, `chain_milestones`, `chain_events`, `indexer_state`.

Off-chain and on-chain records are joined by hash. For example, `players.profile_hash` matches `chain_players.profile_hash`, and `chain_funds.metadata_hash` matches `commitments.hash`.

## Checks

```bash
npm run lint && npm run typecheck && npm test && npm run build
```

The 22 tests cover SEP-10 sign-in and replay, pairing, the JWT, config, player privacy and redaction, document access rules, and an indexed end-to-end sponsorship (fund accounting, idempotency, passport crediting rules, disputes, role revocation). They run against real PostgreSQL (PGlite) using the shipped migrations.

## Deploy

`Dockerfile` builds a production image. Run `npm run migrate:up` as a separate release step; the server refuses to start against an unmigrated database. Provide `DATABASE_URL`, `JWT_SECRET` and `SEP10_SIGNING_SECRET` at runtime, and persist `UPLOAD_DIR` (`/data/uploads`) on private, backed-up storage.

## License

MIT, see [LICENSE](LICENSE).
