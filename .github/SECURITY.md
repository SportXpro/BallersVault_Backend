# Security policy

BallersVault holds sponsors' funds in escrow and stores private records about young players.
Please report vulnerabilities privately.

## Reporting

Use GitHub's **private vulnerability reporting** (Security → Report a vulnerability) on the
affected repository. Do not open a public issue for security problems.

Include the affected component, the steps to reproduce, and the impact you expect. We aim to
acknowledge a report within 3 working days.

## Especially in scope

- Any way to move escrowed USDC other than to an approved supplier through a fully approved
  request, or to sponsors as a refund after cancellation.
- Bypassing independent verification, the dispute window, or the one-address-one-role rule.
- Exposing a player's private data (identity, birth date, guardian details, documents), above
  all for players under 18.
- Authentication bypass (SEP-10 challenge, API tokens, device pairing codes).

## Out of scope

Testnet-only denial of service, missing best-practice headers with no demonstrated impact, and
issues in third-party wallets.
