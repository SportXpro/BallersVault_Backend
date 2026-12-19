/**
 * Environment configuration. Every problem is collected and reported at once, naming the
 * variable and never echoing its value, so a misconfigured deployment fails at boot.
 */

export interface Config {
  readonly nodeEnv: "development" | "test" | "production";
  readonly httpHost: string;
  readonly httpPort: number;
  readonly databaseUrl: string;
  readonly jwtSecret: string;
  readonly jwtTtlSeconds: number;
  /** SEP-10 server signing secret (S...). Signs challenges only; never holds funds. */
  readonly sep10SigningSecret: string;
  readonly homeDomain: string;
  readonly webAuthDomain: string;
  readonly networkPassphrase: string;
  readonly rpcUrl: string;
  /** ballers-vault contract id (C...). Empty disables the indexer. */
  readonly contractId: string;
  readonly indexerEnabled: boolean;
  readonly indexerStartLedger: number;
  readonly indexerPollMs: number;
  readonly uploadDir: string;
  readonly maxUploadBytes: number;
  readonly corsOrigins: readonly string[];
}

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n  - ${problems.join("\n  - ")}`);
    this.name = "ConfigError";
  }
}

type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const read = (name: string): string | undefined => {
    const v = env[name]?.trim();
    return v === undefined || v === "" ? undefined : v;
  };
  const required = (name: string): string => {
    const v = read(name);
    if (v === undefined) problems.push(`${name} is required`);
    return v ?? "";
  };
  const int = (name: string, fallback: number, min: number): number => {
    const raw = read(name);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min) {
      problems.push(`${name} must be an integer >= ${min}`);
      return fallback;
    }
    return n;
  };
  const bool = (name: string, fallback: boolean): boolean => {
    const raw = read(name);
    if (raw === undefined) return fallback;
    if (raw === "true") return true;
    if (raw === "false") return false;
    problems.push(`${name} must be true or false`);
    return fallback;
  };

  const nodeEnvRaw = read("NODE_ENV") ?? "development";
  if (!["development", "test", "production"].includes(nodeEnvRaw)) {
    problems.push("NODE_ENV must be development, test or production");
  }
  const nodeEnv = nodeEnvRaw as Config["nodeEnv"];

  const jwtSecret = required("JWT_SECRET");
  if (jwtSecret !== "" && jwtSecret.length < 32) {
    problems.push("JWT_SECRET must be at least 32 characters");
  }
  const sep10SigningSecret = required("SEP10_SIGNING_SECRET");
  if (sep10SigningSecret !== "" && !/^S[A-Z2-7]{55}$/.test(sep10SigningSecret)) {
    problems.push("SEP10_SIGNING_SECRET must be a Stellar secret seed (S...)");
  }
  const contractId = read("CONTRACT_ID") ?? "";
  if (contractId !== "" && !/^C[A-Z2-7]{55}$/.test(contractId)) {
    problems.push("CONTRACT_ID must be a Soroban contract id (C...)");
  }
  const indexerEnabled = bool("INDEXER_ENABLED", contractId !== "");
  if (indexerEnabled && contractId === "") {
    problems.push("INDEXER_ENABLED=true requires CONTRACT_ID");
  }

  const config: Config = {
    nodeEnv,
    httpHost: read("HTTP_HOST") ?? "127.0.0.1",
    httpPort: int("HTTP_PORT", 8080, 1),
    databaseUrl: required("DATABASE_URL"),
    jwtSecret,
    jwtTtlSeconds: int("JWT_TTL_SECONDS", 12 * 3600, 60),
    sep10SigningSecret,
    homeDomain: read("SEP10_HOME_DOMAIN") ?? "ballersvault.app",
    webAuthDomain: read("SEP10_WEB_AUTH_DOMAIN") ?? "localhost",
    networkPassphrase: read("STELLAR_NETWORK_PASSPHRASE") ?? TESTNET_PASSPHRASE,
    rpcUrl: read("STELLAR_RPC_URL") ?? "https://soroban-testnet.stellar.org",
    contractId,
    indexerEnabled,
    indexerStartLedger: int("INDEXER_START_LEDGER", 0, 0),
    indexerPollMs: int("INDEXER_POLL_MS", 5000, 500),
    uploadDir: read("UPLOAD_DIR") ?? "./.data/uploads",
    maxUploadBytes: int("MAX_UPLOAD_BYTES", 10 * 1024 * 1024, 1024),
    corsOrigins: (read("CORS_ORIGINS") ?? "http://localhost:3000")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  };
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}
