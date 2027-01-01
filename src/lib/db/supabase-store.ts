import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decryptSensitiveDocument,
  encryptSensitiveDocument,
  hasEncryptedSensitiveFieldProjection,
  isRsaProtectedDocument,
  RSA_PROTECTED_COLLECTIONS,
  type RsaProtectedDocument,
} from "@/lib/sensitive-record-encryption";
import type { UserEncryptionKeyring } from "@/lib/user-encryption";

export type StoredDocument = Record<string, unknown> & { _id: string };
type Query = Record<string, unknown>;
type Projection = Record<string, 0 | 1 | boolean>;
type Row = { id: string; document: StoredDocument; revision: number };
type AggregateSpec = Record<string, unknown>;

const PAGE_SIZE = 1000;
const CAS_RETRIES = 5;
const DATE_FIELDS = new Set([
  "createdAt",
  "updatedAt",
  "lastSeenAt",
  "acquiredAt",
  "borrowedAt",
  "dueAt",
  "returnedAt",
  "readyAt",
  "expiresAt",
  "resolvedAt",
  "emailedAt",
  "readAt",
]);

function supabaseError(error: { code?: string; message: string }): Error {
  if (error.code === "42P01") {
    return new Error("Supabase table public.app_documents is missing. Apply the SQL in supabase/migrations before starting BooksNow.");
  }
  const failure = new Error(`Supabase database error${error.code ? ` (${error.code})` : ""}: ${error.message}`);
  Object.assign(failure, { code: error.code });
  return failure;
}

function reviveDates(value: unknown, fieldName?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => reviveDates(item));
  if (value && typeof value === "object") {
    if (value instanceof Date) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, reviveDates(item, key)]));
  }
  if (
    typeof value === "string" &&
    fieldName &&
    DATE_FIELDS.has(fieldName) &&
    !Number.isNaN(Date.parse(value))
  ) {
    return new Date(value);
  }
  return value;
}

function serialize(document: StoredDocument): StoredDocument {
  return JSON.parse(JSON.stringify(document)) as StoredDocument;
}

interface DocumentStore {
  list(collection: string): Promise<Row[]>;
  insert(collection: string, documents: StoredDocument[]): Promise<void>;
  update(collection: string, row: Row, document: StoredDocument): Promise<boolean>;
  delete(collection: string, row: Row): Promise<boolean>;
  clear(collection: string): Promise<void>;
}

class SupabaseDocumentStore implements DocumentStore {
  constructor(private readonly client: SupabaseClient) {}

  async list(collection: string): Promise<Row[]> {
    const rows: Row[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await this.client
        .from("app_documents")
        .select("id, document, revision")
        .eq("collection", collection)
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw supabaseError(error);
      const page = data ?? [];
      rows.push(
        ...page.map((row) => ({
          id: row.id as string,
          document: reviveDates(row.document) as StoredDocument,
          revision: row.revision as number,
        })),
      );
      if (page.length < PAGE_SIZE) return rows;
    }
  }

  async insert(collection: string, documents: StoredDocument[]): Promise<void> {
    if (!documents.length) return;
    const { error } = await this.client.from("app_documents").insert(
      documents.map((document) => ({
        collection,
        id: document._id,
        document: serialize(document),
      })),
    );
    if (error) throw supabaseError(error);
  }

  async update(collection: string, row: Row, document: StoredDocument): Promise<boolean> {
    const { data, error } = await this.client
      .from("app_documents")
      .update({ document: serialize(document), revision: row.revision + 1 })
      .eq("collection", collection)
      .eq("id", row.id)
      .eq("revision", row.revision)
      .select("id")
      .maybeSingle();
    if (error) throw supabaseError(error);
    return Boolean(data);
  }

  async delete(collection: string, row: Row): Promise<boolean> {
    const { data, error } = await this.client
      .from("app_documents")
      .delete()
      .eq("collection", collection)
      .eq("id", row.id)
      .eq("revision", row.revision)
      .select("id");
    if (error) throw supabaseError(error);
    return Boolean(data?.length);
  }

  async clear(collection: string): Promise<void> {
    const { error } = await this.client.from("app_documents").delete().eq("collection", collection);
    if (error) throw supabaseError(error);
  }
}

export class RsaProtectedDocumentStore implements DocumentStore {
  constructor(
    private readonly store: DocumentStore,
    private readonly keyring: UserEncryptionKeyring,
  ) {}

  async list(collection: string): Promise<Row[]> {
    const rows = await this.store.list(collection);
    if (!(RSA_PROTECTED_COLLECTIONS as readonly string[]).includes(collection)) return rows;
    return rows.map((row) => ({
      ...row,
      document: reviveDates(
        decryptSensitiveDocument(collection, row.document as RsaProtectedDocument, this.keyring),
      ) as StoredDocument,
    }));
  }

  async insert(collection: string, documents: StoredDocument[]): Promise<void> {
    await this.store.insert(
      collection,
      documents.map((document) =>
        encryptSensitiveDocument(collection, document as RsaProtectedDocument, this.keyring),
      ),
    );
  }

  async update(collection: string, row: Row, document: StoredDocument): Promise<boolean> {
    return this.store.update(
      collection,
      row,
      encryptSensitiveDocument(collection, document as RsaProtectedDocument, this.keyring),
    );
  }

  delete(collection: string, row: Row): Promise<boolean> {
    return this.store.delete(collection, row);
  }

  clear(collection: string): Promise<void> {
    return this.store.clear(collection);
  }

  async encryptExistingDocuments(): Promise<number> {
    let migrated = 0;
    for (const collection of RSA_PROTECTED_COLLECTIONS) {
      const rows = await this.store.list(collection);
      for (const row of rows) {
        const document = row.document as RsaProtectedDocument;
        const plaintextDocument = isRsaProtectedDocument(document)
          ? decryptSensitiveDocument(collection, document, this.keyring)
          : document;
        if (
          isRsaProtectedDocument(document) &&
          hasEncryptedSensitiveFieldProjection(collection, document, plaintextDocument, this.keyring)
        ) {
          continue;
        }
        const protectedDocument = encryptSensitiveDocument(collection, plaintextDocument, this.keyring);
        const updated = await this.store.update(collection, row, protectedDocument);
        if (!updated) {
          throw new Error(
            `Sensitive ${collection} record ${row.id} changed during encryption; restart the app to resume.`,
          );
        }
        migrated++;
      }
    }
    return migrated;
  }
}

class MemoryDocumentStore implements DocumentStore {
  private readonly collections = new Map<string, Map<string, Row>>();

  async list(collection: string): Promise<Row[]> {
    return [...(this.collections.get(collection)?.values() ?? [])].map((row) => structuredClone(row));
  }

  async insert(collection: string, documents: StoredDocument[]): Promise<void> {
    const rows = this.collection(collection);
    for (const document of documents) {
      const hasDuplicateNotificationKey =
        collection === "notifications" &&
        [...rows.values()].some((row) => row.document.dedupeKey === document.dedupeKey);
      if (rows.has(document._id) || hasDuplicateNotificationKey) {
        const error = new Error("Duplicate document id.");
        Object.assign(error, { code: "23505" });
        throw error;
      }
      rows.set(document._id, { id: document._id, document: structuredClone(document), revision: 0 });
    }
  }

  async update(collection: string, row: Row, document: StoredDocument): Promise<boolean> {
    const rows = this.collection(collection);
    const current = rows.get(row.id);
    if (!current || current.revision !== row.revision) return false;
    rows.set(row.id, { id: row.id, document: structuredClone(document), revision: row.revision + 1 });
    return true;
  }

  async delete(collection: string, row: Row): Promise<boolean> {
    const rows = this.collection(collection);
    const current = rows.get(row.id);
    if (!current || current.revision !== row.revision) return false;
    return rows.delete(row.id);
  }

  async clear(collection: string): Promise<void> {
    this.collections.delete(collection);
  }

  private collection(name: string): Map<string, Row> {
    let rows = this.collections.get(name);
    if (!rows) {
      rows = new Map();
      this.collections.set(name, rows);
    }
    return rows;
  }
}

function getPath(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => {
    if (!current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, value);
}

function equal(left: unknown, right: unknown): boolean {
  if (left instanceof Date || right instanceof Date) {
    const leftTime = left instanceof Date ? left.getTime() : Date.parse(String(left));
    const rightTime = right instanceof Date ? right.getTime() : Date.parse(String(right));
    return leftTime === rightTime;
  }
  if (left === right) return true;
  if (left && right && typeof left === "object" && typeof right === "object") {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return false;
}

function compare(left: unknown, right: unknown): number {
  if (left instanceof Date || right instanceof Date) {
    const a = left instanceof Date ? left.getTime() : Date.parse(String(left));
    const b = right instanceof Date ? right.getTime() : Date.parse(String(right));
    return a - b;
  }
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left ?? "").localeCompare(String(right ?? ""));
}

function matchesCondition(actual: unknown, condition: unknown): boolean {
  if (condition instanceof RegExp) {
    condition.lastIndex = 0;
    return typeof actual === "string" && condition.test(actual);
  }
  if (condition && typeof condition === "object" && !(condition instanceof Date)) {
    const operators = condition as Record<string, unknown>;
    const entries = Object.entries(operators);
    if (!entries.some(([key]) => key.startsWith("$"))) {
      return Array.isArray(actual) && !Array.isArray(condition)
        ? actual.some((item) => equal(item, condition))
        : equal(actual, condition);
    }
    return entries.every(([operator, expected]) => {
      if (operator === "$in") {
        return Array.isArray(expected) && expected.some((value) =>
          Array.isArray(actual) ? actual.some((item) => matchesCondition(item, value)) : matchesCondition(actual, value),
        );
      }
      if (operator === "$nin") {
        return Array.isArray(expected) && !expected.some((value) =>
          Array.isArray(actual) ? actual.some((item) => matchesCondition(item, value)) : matchesCondition(actual, value),
        );
      }
      if (operator === "$ne") return !matchesCondition(actual, expected);
      if (operator === "$eq") return matchesCondition(actual, expected);
      if (operator === "$exists") return Boolean(expected) === (actual !== undefined);
      if (operator === "$lt") return actual !== undefined && compare(actual, expected) < 0;
      if (operator === "$lte") return actual !== undefined && compare(actual, expected) <= 0;
      if (operator === "$gt") return actual !== undefined && compare(actual, expected) > 0;
      if (operator === "$gte") return actual !== undefined && compare(actual, expected) >= 0;
      if (operator === "$regex") {
        const regex = expected instanceof RegExp ? expected : new RegExp(String(expected), String(operators.$options ?? ""));
        regex.lastIndex = 0;
        return typeof actual === "string" && regex.test(actual);
      }
      if (operator === "$options") return true;
      return false;
    });
  }
  if (Array.isArray(actual) && !Array.isArray(condition)) return actual.some((item) => equal(item, condition));
  if (condition === null) return actual === null || actual === undefined;
  return equal(actual, condition);
}

function matches(document: StoredDocument, query: Query): boolean {
  return Object.entries(query).every(([field, condition]) => {
    if (field === "$or") return Array.isArray(condition) && condition.some((part) => matches(document, part as Query));
    if (field === "$and") return Array.isArray(condition) && condition.every((part) => matches(document, part as Query));
    if (field === "$nor") return Array.isArray(condition) && condition.every((part) => !matches(document, part as Query));
    return matchesCondition(getPath(document, field), condition);
  });
}

function setPath(document: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = document;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!next || typeof next !== "object" || Array.isArray(next)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

function project<T extends StoredDocument>(document: T, projection?: Projection): T {
  if (!projection) return document;
  const inclusions = Object.entries(projection).filter(([, include]) => include);
  if (inclusions.length) {
    const result: Record<string, unknown> = {};
    if (projection._id !== 0 && "_id" in document) result._id = document._id;
    for (const [path] of inclusions) {
      const value = getPath(document, path);
      if (value !== undefined) setPath(result, path, value);
    }
    return result as T;
  }
  const result = structuredClone(document) as Record<string, unknown>;
  for (const [path, include] of Object.entries(projection)) if (!include) {
    const parts = path.split(".");
    const parent = parts.slice(0, -1).reduce<Record<string, unknown> | undefined>((current, part) => {
      const next = current?.[part];
      return next && typeof next === "object" ? (next as Record<string, unknown>) : undefined;
    }, result);
    if (parent) delete parent[parts[parts.length - 1]];
  }
  return result as T;
}

function sortDocuments<T extends StoredDocument>(documents: T[], spec: Query): T[] {
  const fields = Object.entries(spec);
  if (!fields.length) return documents;
  return documents.sort((left, right) => {
    for (const [field, direction] of fields) {
      const result = compare(getPath(left, field), getPath(right, field));
      if (result !== 0) return result * (Number(direction) < 0 ? -1 : 1);
    }
    return 0;
  });
}

function applyUpdate(document: StoredDocument, update: Query, inserting = false): StoredDocument {
  const operations = Object.keys(update).some((key) => key.startsWith("$"));
  const result = operations ? structuredClone(document) : { ...document };
  if (!operations) return { ...update, _id: document._id } as StoredDocument;

  const set = update.$set as Query | undefined;
  const setOnInsert = inserting ? (update.$setOnInsert as Query | undefined) : undefined;
  for (const [field, value] of Object.entries(setOnInsert ?? {})) setPath(result, field, value);
  for (const [field, value] of Object.entries(set ?? {})) setPath(result, field, value);
  for (const [field, value] of Object.entries((update.$unset as Query | undefined) ?? {})) {
    if (value) {
      const parts = field.split(".");
      const parent = parts.slice(0, -1).reduce<Record<string, unknown> | undefined>((current, part) => {
        const next = current?.[part];
        return next && typeof next === "object" ? (next as Record<string, unknown>) : undefined;
      }, result);
      if (parent) delete parent[parts[parts.length - 1]];
    }
  }
  for (const [field, amount] of Object.entries((update.$inc as Query | undefined) ?? {})) {
    setPath(result, field, Number(getPath(result, field) ?? 0) + Number(amount));
  }
  return result;
}

function valueOf(expression: unknown, document: StoredDocument): unknown {
  if (typeof expression === "string" && expression.startsWith("$")) return getPath(document, expression.slice(1));
  if (Array.isArray(expression)) return expression.map((item) => valueOf(item, document));
  if (expression && typeof expression === "object" && !(expression instanceof Date)) {
    const object = expression as Record<string, unknown>;
    if ("$eq" in object) {
      const [left, right] = valueOf(object.$eq, document) as unknown[];
      return equal(left, right);
    }
    if ("$cond" in object) {
      const [test, yes, no] = object.$cond as unknown[];
      return valueOf(valueOf(test, document) ? yes : no, document);
    }
    return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, valueOf(value, document)]));
  }
  return expression;
}

function runAggregate<T extends object>(documents: StoredDocument[], pipeline: AggregateSpec[]): T[] {
  let result = documents;
  for (const stage of pipeline) {
    if ("$match" in stage) {
      result = result.filter((document) => matches(document, stage.$match as Query));
      continue;
    }
    if (!("$group" in stage)) throw new Error(`Unsupported aggregation stage: ${Object.keys(stage)[0]}`);
    const group = stage.$group as Query;
    const groups = new Map<string, { key: unknown; rows: StoredDocument[] }>();
    for (const document of result) {
      const key = valueOf(group._id, document);
      const serialized = JSON.stringify(key) ?? "undefined";
      const current = groups.get(serialized) ?? { key, rows: [] };
      current.rows.push(document);
      groups.set(serialized, current);
    }
    result = [...groups.values()].map(({ key, rows }) => {
      const output: Record<string, unknown> = { _id: key };
      for (const [field, expression] of Object.entries(group)) {
        if (field === "_id" || !expression || typeof expression !== "object") continue;
        const accumulator = expression as Record<string, unknown>;
        if ("$sum" in accumulator) {
          output[field] = rows.reduce((sum, row) => {
            const value = valueOf(accumulator.$sum, row);
            return sum + (typeof value === "number" ? value : 0);
          }, 0);
        } else if ("$avg" in accumulator) {
          const values = rows.map((row) => valueOf(accumulator.$avg, row)).filter((value): value is number => typeof value === "number");
          output[field] = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
        } else {
          throw new Error(`Unsupported aggregation accumulator: ${Object.keys(accumulator)[0]}`);
        }
      }
      return output as StoredDocument;
    });
  }
  return result as T[];
}

class DocumentCursor<T extends object> {
  private sortSpec: Query = {};
  private maximum: number | undefined;
  private offset = 0;

  constructor(
    private readonly load: () => Promise<T[]>,
    private readonly projection?: Projection,
  ) {}

  sort(spec: Query): this {
    this.sortSpec = spec;
    return this;
  }

  limit(maximum: number): this {
    this.maximum = maximum;
    return this;
  }

  skip(offset: number): this {
    this.offset = offset;
    return this;
  }

  async toArray(): Promise<T[]> {
    let documents = sortDocuments((await this.load()) as StoredDocument[], this.sortSpec).slice(this.offset) as T[];
    if (this.maximum !== undefined) documents = documents.slice(0, this.maximum);
    if (!this.projection) return documents;
    return documents.map((document) => project(document as StoredDocument, this.projection) as T);
  }

  async next(): Promise<T | null> {
    return (await this.limit(1).toArray())[0] ?? null;
  }
}

export class DocumentCollection<T extends StoredDocument> {
  constructor(
    private readonly name: string,
    private readonly store: DocumentStore,
  ) {}

  find(query: object = {}, options: { projection?: Projection } = {}): DocumentCursor<T> {
    return new DocumentCursor(
      async () => (await this.store.list(this.name)).map((row) => row.document as T).filter((doc) => matches(doc, query as Query)),
      options.projection,
    );
  }

  async findOne(query: object = {}, options: { projection?: Projection; sort?: Query } = {}): Promise<T | null> {
    const cursor = this.find(query, options);
    if (options.sort) cursor.sort(options.sort);
    return cursor.limit(1).next();
  }

  async insertOne(document: T): Promise<{ insertedId: string }> {
    await this.store.insert(this.name, [document]);
    return { insertedId: document._id };
  }

  async insertMany(documents: T[]): Promise<{ insertedCount: number }> {
    await this.store.insert(this.name, documents);
    return { insertedCount: documents.length };
  }

  async updateOne(query: object, update: object, options: { upsert?: boolean } = {}): Promise<{ matchedCount: number; modifiedCount: number; upsertedId?: string }> {
    const filter = query as Query;
    for (let retry = 0; retry < CAS_RETRIES; retry++) {
      const rows = await this.store.list(this.name);
      const row = rows.find((candidate) => matches(candidate.document, filter));
      if (!row) {
        if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
        const inserted = applyUpdate({ _id: String((update as Query)._id ?? randomUUID()) }, update as Query, true) as T;
        await this.store.insert(this.name, [inserted]);
        return { matchedCount: 0, modifiedCount: 0, upsertedId: inserted._id };
      }
      if (await this.store.update(this.name, row, applyUpdate(row.document, update as Query) as T)) {
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }
    throw new Error(`Concurrent update did not settle for ${this.name}.`);
  }

  async updateMany(query: object, update: object): Promise<{ matchedCount: number; modifiedCount: number }> {
    const filter = query as Query;
    const rows = (await this.store.list(this.name)).filter((row) => matches(row.document, filter));
    let modifiedCount = 0;
    for (const row of rows) {
      if (await this.store.update(this.name, row, applyUpdate(row.document, update as Query) as T)) modifiedCount++;
    }
    return { matchedCount: rows.length, modifiedCount };
  }

  async findOneAndUpdate(
    query: object,
    update: object,
    options: { returnDocument?: "before" | "after" } = {},
  ): Promise<T | null> {
    const filter = query as Query;
    for (let retry = 0; retry < CAS_RETRIES; retry++) {
      const row = (await this.store.list(this.name)).find((candidate) => matches(candidate.document, filter));
      if (!row) return null;
      const updated = applyUpdate(row.document, update as Query) as T;
      if (await this.store.update(this.name, row, updated)) {
        return options.returnDocument === "before" ? (row.document as T) : updated;
      }
    }
    throw new Error(`Concurrent update did not settle for ${this.name}.`);
  }

  async deleteOne(query: object): Promise<{ deletedCount: number }> {
    const row = (await this.store.list(this.name)).find((candidate) => matches(candidate.document, query as Query));
    return { deletedCount: row && (await this.store.delete(this.name, row)) ? 1 : 0 };
  }

  async deleteMany(query: object): Promise<{ deletedCount: number }> {
    const rows = (await this.store.list(this.name)).filter((row) => matches(row.document, query as Query));
    let deletedCount = 0;
    for (const row of rows) if (await this.store.delete(this.name, row)) deletedCount++;
    return { deletedCount };
  }

  async countDocuments(query: object = {}): Promise<number> {
    return (await this.find(query).toArray()).length;
  }

  async distinct<K extends keyof T>(field: K, query: object = {}): Promise<T[K][]> {
    const values = (await this.find(query).toArray()).map((document) => getPath(document, String(field))).filter((value) => value !== undefined);
    const unique = new Map(values.map((value) => [JSON.stringify(value), value]));
    return [...unique.values()] as T[K][];
  }

  aggregate<R extends object = Record<string, unknown>>(pipeline: AggregateSpec[]): DocumentCursor<R> {
    return new DocumentCursor(async () => runAggregate<R>((await this.store.list(this.name)).map((row) => row.document), pipeline));
  }

  async drop(): Promise<void> {
    await this.store.clear(this.name);
  }
}

export type DatabaseClient = SupabaseClient | null;

export function createDocumentCollections(
  client: SupabaseClient,
  keyring?: UserEncryptionKeyring,
): {
  store: DocumentStore;
  client: SupabaseClient;
  encryptExistingSensitiveDocuments: () => Promise<number>;
} {
  const rawStore = new SupabaseDocumentStore(client);
  const protectedStore = keyring ? new RsaProtectedDocumentStore(rawStore, keyring) : null;
  return {
    store: protectedStore ?? rawStore,
    client,
    encryptExistingSensitiveDocuments: () => protectedStore?.encryptExistingDocuments() ?? Promise.resolve(0),
  };
}

export function createMemoryStore(): DocumentStore {
  return new MemoryDocumentStore();
}
