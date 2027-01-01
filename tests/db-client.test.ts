import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const dbCache = globalThis as typeof globalThis & {
  __libraryDb?: Promise<unknown>;
  __libraryDbCacheVersion?: number;
};

afterEach(() => {
  delete dbCache.__libraryDb;
  delete dbCache.__libraryDbCacheVersion;
  vi.resetModules();
});

describe("database client cache", () => {
  it("invalidates a pre-encryption global DB instance after a store shape change", async () => {
    const stale = Promise.resolve({});
    dbCache.__libraryDb = stale;
    dbCache.__libraryDbCacheVersion = 2;

    const { createMemoryDb } = await import("@/lib/db/client");
    const db = createMemoryDb();

    expect(dbCache.__libraryDb).toBeUndefined();
    expect(dbCache.__libraryDbCacheVersion).toBe(3);
    expect(db.supportIssues).toBeDefined();
    expect(db.supportMessages).toBeDefined();
  });
});
