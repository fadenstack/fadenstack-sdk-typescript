import { toProvenancePolicy, type FadenstackClient, type ProvenancePolicy } from "@fadenstack/client";
import { userStoreName, type StorePrincipal } from "@fadenstack/agents";

/**
 * The base name of the database the last marking rule read from each server is kept in, one per person (as the agent's
 * `userDatabaseNames().provenancePolicy`, which "Remove my data" deletes).
 */
export const KEPT_POLICIES_DATABASE = "fadenstack-provenance-policy";
const STORE = "policies";

/**
 * The last marking rule each server gave, as it gave it, by server: used when the rule cannot be read, so an organisation's
 * rule holds while its server does not answer. 0.3.4. .NET: `IKeptPolicies`.
 */
export interface KeptPolicies {
  /** The rule kept for this server; undefined when there is none. */
  read(server: string): Promise<Required<ProvenancePolicy> | undefined>;
  keep(server: string, policy: Required<ProvenancePolicy>): Promise<void>;
  /** Forgets every kept rule: "Remove my data" calls it on a host's own store. Without it the store stays the host's to clear. */
  clear?(): Promise<void>;
  close?(): void;
}

/** Kept for the run only: for a host without IndexedDB, and tests. */
export class MemoryKeptPolicies implements KeptPolicies {
  readonly #kept = new Map<string, Required<ProvenancePolicy>>();

  async read(server: string): Promise<Required<ProvenancePolicy> | undefined> {
    const kept = this.#kept.get(server);
    return kept ? structuredClone(kept) : undefined;
  }

  async keep(server: string, policy: Required<ProvenancePolicy>): Promise<void> {
    this.#kept.set(server, structuredClone(policy));
  }

  async clear(): Promise<void> {
    this.#kept.clear();
  }
}

/** Kept on the device, in the person's own database (`fadenstack-provenance-policy:<tenant>:<user>`). */
export class IndexedDbKeptPolicies implements KeptPolicies {
  readonly #factory: IDBFactory;
  readonly #name: string;
  #db: Promise<IDBDatabase> | undefined;

  constructor(factory: IDBFactory, principal: StorePrincipal | undefined) {
    this.#factory = factory;
    this.#name = userStoreName(KEPT_POLICIES_DATABASE, principal);
  }

  get databaseName(): string {
    return this.#name;
  }

  async read(server: string): Promise<Required<ProvenancePolicy> | undefined> {
    const db = await this.#open();
    const kept = await done<unknown>(db.transaction([STORE], "readonly").objectStore(STORE).get(server));
    // What was kept is read as the server's answer is: anything else in it falls back to the contract's values.
    return kept && typeof kept === "object" ? toProvenancePolicy(kept) : undefined;
  }

  async keep(server: string, policy: Required<ProvenancePolicy>): Promise<void> {
    const db = await this.#open();
    const tx = db.transaction([STORE], "readwrite");
    const finished = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("The marking rule was not kept."));
      tx.onabort = () => reject(tx.error ?? new Error("The marking rule was not kept."));
    });
    tx.objectStore(STORE).put(structuredClone(policy), server);
    await finished;
  }

  close(): void {
    void this.#db?.then((db) => db.close(), () => undefined);
    this.#db = undefined;
  }

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.#factory.open(this.#name, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => {
        const db = request.result;
        // "Remove my data" deletes the database: closed at once, so it is not blocked; the next read opens it again.
        db.onversionchange = () => {
          db.close();
          this.#db = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error("The kept marking rules could not be opened."));
      request.onblocked = () => reject(new Error("The kept marking rules are open elsewhere."));
    }).catch((error: unknown) => {
      this.#db = undefined;
      throw error;
    });
    return this.#db;
  }
}

/**
 * The server a rule is kept for: the address its sign-in is kept under (the API's address, else the server's), normalised (scheme
 * and host in lower case, punycode, no default port, no trailing slash), and the agent. Undefined for an agent without a server.
 */
export function policyServerKey(client: FadenstackClient | undefined): string | undefined {
  if (!client) return undefined;
  let url: URL;
  try {
    url = new URL(String(client.options.apiUrl ?? client.options.serverUrl));
  } catch {
    return undefined;
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}|${client.options.agent ?? ""}`;
}

function done<T>(request: IDBRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error("The kept marking rule could not be read."));
  });
}
