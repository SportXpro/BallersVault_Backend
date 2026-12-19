import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** Where uploaded document bytes live. Keys are server-generated UUIDs, never user input. */
export interface DocumentStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
}

const KEY = /^[0-9a-f-]{36}$/;

export function diskStore(dir: string): DocumentStore {
  const root = resolve(dir);
  const path = (key: string) => {
    if (!KEY.test(key)) throw new Error("invalid storage key");
    return join(root, key);
  };
  return {
    async put(key, bytes) {
      await mkdir(root, { recursive: true });
      await writeFile(path(key), bytes, { flag: "wx" });
    },
    async get(key) {
      return new Uint8Array(await readFile(path(key)));
    },
  };
}

export function memoryStore(): DocumentStore {
  const files = new Map<string, Uint8Array>();
  return {
    put(key, bytes) {
      files.set(key, bytes);
      return Promise.resolve();
    },
    get(key) {
      const f = files.get(key);
      return f === undefined ? Promise.reject(new Error("missing")) : Promise.resolve(f);
    },
  };
}
