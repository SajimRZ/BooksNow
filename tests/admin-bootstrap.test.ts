import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("grantLibraryAdmin", () => {
  it("promotes a member only in the selected library", async () => {
    const [{ createMemoryDb, newId }, { LIBRARY_DEFAULTS }] = await Promise.all([
      import("@/lib/db/client"),
      import("@/lib/db/schema"),
    ]);
    const { grantLibraryAdmin } = await import("@/lib/admin-bootstrap");
    const db = createMemoryDb();
    const userId = newId();
    const createdAt = new Date();
    const user = {
      _id: userId,
      id: userId,
      email: "admin@example.test",
      name: "Showcase Admin",
      image: null,
      passwordHash: "hashed-password",
      totpSecret: "totp-secret",
      totpEnabled: true,
      isDemo: false,
      lastSeenAt: null,
      createdAt,
    };
    await db.users.insertOne(user);

    const libraries = [
      { id: newId(), slug: "central", name: "Central Library", code: "CEN" },
      { id: newId(), slug: "riverside", name: "Riverside Library", code: "RIV" },
    ];
    for (const library of libraries) {
      await db.libraries.insertOne({ _id: library.id, ...library, ...LIBRARY_DEFAULTS, createdAt });
      const membershipId = newId();
      await db.memberships.insertOne({
        _id: membershipId,
        libraryId: library.id,
        userId,
        role: "member",
        createdAt,
      });

    }

    const result = await grantLibraryAdmin(db, " ADMIN@example.test ", "CENTRAL");

    expect(result).toEqual({ changed: true, email: "admin@example.test", libraryName: "Central Library" });
    expect((await db.memberships.findOne({ libraryId: libraries[0].id, userId }))?.role).toBe("admin");
    expect((await db.memberships.findOne({ libraryId: libraries[1].id, userId }))?.role).toBe("member");
  });

  it("grants admin in every library and adds missing memberships", async () => {
    const [{ createMemoryDb, newId }, { LIBRARY_DEFAULTS }, { grantAllLibrariesAdmin }] = await Promise.all([
      import("@/lib/db/client"),
      import("@/lib/db/schema"),
      import("@/lib/admin-bootstrap"),
    ]);
    const db = createMemoryDb();
    const userId = newId();
    const createdAt = new Date();
    await db.users.insertOne({
      _id: userId,
      email: "admin@example.test",
      name: "Showcase Admin",
      image: null,
      passwordHash: "hashed-password",
      totpSecret: "totp-secret",
      totpEnabled: true,
      isDemo: false,
      lastSeenAt: null,
      createdAt,
    });

    const libraries = [
      { id: newId(), slug: "central", name: "Central Library", code: "CEN" },
      { id: newId(), slug: "riverside", name: "Riverside Library", code: "RIV" },
      { id: newId(), slug: "west", name: "West Library", code: "WST" },
    ];
    for (const library of libraries) {
      await db.libraries.insertOne({ _id: library.id, ...library, ...LIBRARY_DEFAULTS, createdAt });
    }
    for (const [index, role] of (["member", "admin"] as const).entries()) {
      await db.memberships.insertOne({
        _id: newId(),
        libraryId: libraries[index].id,
        userId,
        role,
        createdAt,
      });
    }

    const result = await grantAllLibrariesAdmin(db, " ADMIN@example.test ");

    expect(result).toEqual({
      email: "admin@example.test",
      grantedCount: 2,
      alreadyAdminCount: 1,
      libraryNames: ["Central Library", "Riverside Library", "West Library"],
    });
    for (const library of libraries) {
      expect((await db.memberships.findOne({ libraryId: library.id, userId }))?.role).toBe("admin");
    }
  });

  it("requires an existing account", async () => {
    const [{ createMemoryDb }, { grantLibraryAdmin }] = await Promise.all([
      import("@/lib/db/client"),
      import("@/lib/admin-bootstrap"),
    ]);

    await expect(grantLibraryAdmin(createMemoryDb(), "missing@example.test", "central")).rejects.toThrow(
      "Sign up first.",
    );
  });

  it("requires TOTP enrollment before granting admin", async () => {
    const [{ createMemoryDb, newId }, { LIBRARY_DEFAULTS }, { grantLibraryAdmin }] = await Promise.all([
      import("@/lib/db/client"),
      import("@/lib/db/schema"),
      import("@/lib/admin-bootstrap"),
    ]);
    const db = createMemoryDb();
    const libraryId = newId();
    const userId = newId();
    const now = new Date();
    await db.libraries.insertOne({
      _id: libraryId,
      name: "Central Library",
      slug: "central",
      code: "CEN",
      ...LIBRARY_DEFAULTS,
      createdAt: now,
    });
    await db.users.insertOne({
      _id: userId,
      email: "pending@example.test",
      name: "Pending Admin",
      image: null,
      passwordHash: "hashed-password",
      totpSecret: "totp-secret",
      totpEnabled: false,
      isDemo: false,
      lastSeenAt: null,
      createdAt: now,
    });
    const membershipId = newId();
    await db.memberships.insertOne({
      _id: membershipId,
      libraryId,
      userId,
      role: "member",
      createdAt: now,
    });

    await expect(grantLibraryAdmin(db, "pending@example.test", "central")).rejects.toThrow("Complete two-factor setup");
    expect((await db.memberships.findOne({ libraryId, userId }))?.role).toBe("member");
  });
});
