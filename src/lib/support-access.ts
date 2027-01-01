import type { Role } from "@/lib/db/schema";
import { can } from "@/lib/permissions";

export type SupportViewer = {
  userId: string;
  libraryId: string;
  role: Role;
};

export function supportIssueQuery(viewer: SupportViewer) {
  return {
    libraryId: viewer.libraryId,
    ...(can(viewer.role, "support:manage") ? {} : { userId: viewer.userId }),
  };
}

export function canReadSupportIssue(
  viewer: SupportViewer,
  issue: { libraryId: string; userId: string },
): boolean {
  return (
    issue.libraryId === viewer.libraryId &&
    (can(viewer.role, "support:manage") || issue.userId === viewer.userId)
  );
}
