# Contributing to BallersVault

BallersVault is an open-source, proof-of-impact sponsorship protocol for young footballers:
_fund the journey, verify the progress, never own the player._

The system lives in four repositories. Each layer can be worked on independently:

| Repository              | Stack                                             |
| ----------------------- | ------------------------------------------------- |
| `BallersVault_Contract` | Soroban smart contract (Rust)                     |
| `BallersVault_Backend`  | API and chain indexer (Node, Fastify, PostgreSQL) |
| `BallersVault_Frontend` | Web app (Next.js)                                 |
| `BallersVault_Mobile`   | Mobile app (Expo / React Native)                  |

## Workflow

1. Open or pick an issue and say you are working on it.
2. Fork, create a branch (`feat/...`, `fix/...`, `docs/...`), and keep the change focused.
3. Run the repository's checks (see its README). CI runs the same ones.
4. Open a pull request using the template. Describe what changed, why, and how you tested it.

## Ground rules

- **No investment features.** Sponsorship never creates a financial stake in a player: no
  revenue share, no transfer-fee splits, no tokens representing athletes.
- **Protect minors.** Never publish or log a minor's birth date, address, school, contact
  details or documents. Only commitments (hashes) of private records may go on-chain.
- **Keep the two-party rule.** Payment approval must always need parties other than the requester.
- **No secrets in commits.** Use `.env` files (gitignored); only `.env.example` is committed.
- Never deploy contracts or send mainnet transactions from CI or a pull request.
