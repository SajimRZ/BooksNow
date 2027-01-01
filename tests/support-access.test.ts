import { describe, expect, it } from "vitest";
import { canReadSupportIssue, supportIssueQuery } from "@/lib/support-access";
import type { SupportViewer } from "@/lib/support-access";

const member: SupportViewer = { userId: "member-1", libraryId: "library-1", role: "member" };
const issue = { userId: "member-1", libraryId: "library-1" };

describe("support issue access", () => {
  it("limits a member's inbox and issue access to their own library threads", () => {
    expect(supportIssueQuery(member)).toEqual({ userId: "member-1", libraryId: "library-1" });
    expect(canReadSupportIssue(member, issue)).toBe(true);
    expect(canReadSupportIssue(member, { ...issue, userId: "member-2" })).toBe(false);
    expect(canReadSupportIssue(member, { ...issue, libraryId: "library-2" })).toBe(false);
  });

  it("lets librarians and admins read issues only in their current library", () => {
    for (const role of ["librarian", "admin"] as const) {
      const staff = { ...member, role };
      expect(supportIssueQuery(staff)).toEqual({ libraryId: "library-1" });
      expect(canReadSupportIssue(staff, { ...issue, userId: "member-2" })).toBe(true);
      expect(canReadSupportIssue(staff, { ...issue, libraryId: "library-2" })).toBe(false);
    }
  });
});
