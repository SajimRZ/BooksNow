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
  it("invalidates a pre-support-chat global DB instance after a shape change", async () => {
    const stale = Promise.resolve({});
    dbCache.__libraryDb = stale;
    dbCache.__libraryDbCacheVersion = 1;

    const { createMemoryDb } = await import("@/lib/db/client");
    const db = createMemoryDb();

    expect(dbCache.__libraryDb).toBeUndefined();
    expect(dbCache.__libraryDbCacheVersion).toBe(2);
    expect(db.supportIssues).toBeDefined();
    expect(db.supportMessages).toBeDefined();
  });
});
