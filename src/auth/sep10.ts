import { Keypair, StrKey, Transaction, WebAuth } from "@stellar/stellar-sdk";

/**
 * SEP-10 web authentication. The server signs a challenge transaction (never submitted to the
 * network); the wallet co-signs it; the server verifies both signatures and the time bounds.
 */
export interface Sep10Options {
  readonly signingSecret: string;
  readonly homeDomain: string;
  readonly webAuthDomain: string;
  readonly networkPassphrase: string;
  readonly timeoutSeconds?: number;
}

export class Sep10 {
  private readonly server: Keypair;

  constructor(private readonly options: Sep10Options) {
    this.server = Keypair.fromSecret(options.signingSecret);
  }

  get serverAccount(): string {
    return this.server.publicKey();
  }

  challenge(account: string): string {
    if (!StrKey.isValidEd25519PublicKey(account)) {
      throw new Sep10Error("account must be a Stellar public key (G...)");
    }
    return WebAuth.buildChallengeTx(
      this.server,
      account,
      this.options.homeDomain,
      this.options.timeoutSeconds ?? 300,
      this.options.networkPassphrase,
      this.options.webAuthDomain,
    );
  }

  /**
   * Verifies a wallet-signed challenge. Returns the authenticated account, the challenge hash
   * (for replay protection) and when the challenge expires.
   */
  verify(signedXdr: string): { account: string; txHash: string; expiresAt: Date } {
    let read: ReturnType<typeof WebAuth.readChallengeTx>;
    try {
      read = WebAuth.readChallengeTx(
        signedXdr,
        this.server.publicKey(),
        this.options.networkPassphrase,
        this.options.homeDomain,
        this.options.webAuthDomain,
      );
      WebAuth.verifyChallengeTxSigners(
        signedXdr,
        this.server.publicKey(),
        this.options.networkPassphrase,
        [read.clientAccountID],
        this.options.homeDomain,
        this.options.webAuthDomain,
      );
    } catch (error) {
      throw new Sep10Error(error instanceof Error ? error.message : "invalid challenge");
    }
    const tx = new Transaction(signedXdr, this.options.networkPassphrase);
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    return {
      account: read.clientAccountID,
      txHash: Buffer.from(tx.hash()).toString("hex"),
      expiresAt: new Date(maxTime * 1000),
    };
  }
}

export class Sep10Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Sep10Error";
  }
}
