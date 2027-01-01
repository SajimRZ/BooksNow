import {
  decryptVersionedText,
  encryptVersionedText,
  getRsaCiphertextKeyVersion,
  reencryptVersionedTextForKey,
  type UserEncryptionKeyring,
} from "@/lib/user-encryption";

type ReviewRecord = Record<string, unknown> & { _id: string };

function transformReviewRecord(record: unknown, keyring: UserEncryptionKeyring, encrypt: boolean): unknown {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const transformed = { ...record } as Record<string, unknown>;
  if (typeof transformed.body === "string") {
    transformed.body = encrypt
      ? encryptVersionedText(transformed.body, keyring)
      : decryptVersionedText(transformed.body, keyring);
  }
  return transformed;
}

function encryptReviewUpdate(update: unknown, keyring: UserEncryptionKeyring): unknown {
  if (!update || typeof update !== "object" || Array.isArray(update)) return update;
  const encrypted: Record<string, unknown> = {};
  for (const [operator, fields] of Object.entries(update)) {
    if (fields && typeof fields === "object" && !Array.isArray(fields)) {
      encrypted[operator] = transformReviewRecord(fields, keyring, true);
    } else {
      encrypted[operator] = fields;
    }
  }
  return encrypted;
}

export function protectReviewCollection<T extends object>(
  collection: T,
  keyring: UserEncryptionKeyring,
): T {
  return new Proxy(collection, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (typeof method !== "function") return method;

      if (property === "findOne") {
        return async (...args: unknown[]) =>
          transformReviewRecord(await Reflect.apply(method, target, args), keyring, false);
      }
      if (property === "findOneAndUpdate") {
        return async (query: unknown, update: unknown, ...args: unknown[]) =>
          transformReviewRecord(
            await Reflect.apply(method, target, [query, encryptReviewUpdate(update, keyring), ...args]),
            keyring,
            false,
          );
      }
      if (property === "find") {
        return (...args: unknown[]) => {
          const cursor = Reflect.apply(method, target, args);
          if (!cursor || typeof cursor !== "object") {
            throw new Error("The review query returned an invalid cursor.");
          }
          const protectedCursor = new Proxy(cursor, {
            get(cursorTarget, cursorProperty) {
              const cursorMethod = Reflect.get(cursorTarget, cursorProperty, cursorTarget);
              if (cursorProperty === "toArray" && typeof cursorMethod === "function") {
                return async (...cursorArgs: unknown[]) => {
                  const records: unknown = await Reflect.apply(cursorMethod, cursorTarget, cursorArgs);
                  if (!Array.isArray(records)) throw new Error("The review cursor returned an invalid result.");
                  return records.map((record: unknown) => transformReviewRecord(record, keyring, false));
                };
              }
              if (cursorProperty === "next" && typeof cursorMethod === "function") {
                return async (...cursorArgs: unknown[]) =>
                  transformReviewRecord(await Reflect.apply(cursorMethod, cursorTarget, cursorArgs), keyring, false);
              }
              if (typeof cursorMethod === "function") {
                return (...cursorArgs: unknown[]) => {
                  const result = Reflect.apply(cursorMethod, cursorTarget, cursorArgs);
                  return result === cursorTarget ? protectedCursor : result;
                };
              }
              return cursorMethod;
            },
          });
          return protectedCursor;
        };
      }
      if (property === "insertOne") {
        return (record: unknown, ...args: unknown[]) =>
          Reflect.apply(method, target, [transformReviewRecord(record, keyring, true), ...args]);
      }
      if (property === "insertMany") {
        return (records: unknown[], ...args: unknown[]) =>
          Reflect.apply(
            method,
            target,
            [records.map((record) => transformReviewRecord(record, keyring, true)), ...args],
          );
      }
      if (property === "updateOne" || property === "updateMany") {
        return (query: unknown, update: unknown, ...args: unknown[]) =>
          Reflect.apply(method, target, [query, encryptReviewUpdate(update, keyring), ...args]);
      }
      return method.bind(target);
    },
  });
}

export async function encryptExistingReviewBodies(
  reviews: {
    find(query: object): { toArray(): Promise<ReviewRecord[]> };
    updateOne(query: object, update: object): Promise<{ matchedCount: number }>;
  },
  keyring: UserEncryptionKeyring,
): Promise<number> {
  const documents = await reviews.find({}).toArray();
  let migrated = 0;
  for (const review of documents) {
    if (typeof review.body !== "string") continue;
    if (getRsaCiphertextKeyVersion(review.body)) {
      decryptVersionedText(review.body, keyring);
      continue;
    }
    const { matchedCount } = await reviews.updateOne(
      { _id: review._id, body: review.body },
      { $set: { body: encryptVersionedText(review.body, keyring) } },
    );
    if (matchedCount) migrated++;
  }
  return migrated;
}

export function reencryptReviewBodyForKey(
  value: string,
  keyring: UserEncryptionKeyring,
  targetVersion: string,
): string | null {
  return reencryptVersionedTextForKey(value, keyring, targetVersion);
}
