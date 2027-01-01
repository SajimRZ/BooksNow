import { config } from "dotenv";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { createServerSupabaseClient } from "../src/lib/supabase/server";
import {
  activateSupportEccKeyVersion,
  assertSupportEccKeyManagementSchema,
  ensureActiveSupportEccKeyRecord,
  encodeSupportEccPrivateKey,
  generateSupportEccKeyPair,
  listSupportEccKeyRecords,
  loadSupportEccKeyring,
  registerSupportEccKeyRecord,
  resolveSupportEccKeyRecord,
} from "../src/lib/support-key-management";

config({ path: ".env.local" });

function nextKeyVersion(records: Array<{ keyVersion: string }>): { version: string; envName: string } {
  const maximum = records.reduce((highest, record) => {
    const match = /^support-ecc-v(\d+)$/.exec(record.keyVersion);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  const number = maximum + 1;
  return {
    version: `support-ecc-v${number}`,
    envName: `SUPPORT_ECC_V${number}_PRIVATE_KEY_B64`,
  };
}

function setEnvFileValue(contents: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`^${escaped}=.*$`, "m");
  if (matcher.test(contents)) return contents.replace(matcher, line);
  return `${contents.trimEnd()}${contents.endsWith("\n") || !contents ? "" : "\n"}${line}\n`;
}

function persistLocalSecret(name: string, value: string): void {
  let contents: string;
  try {
    contents = readFileSync(".env.local", "utf8");
  } catch {
    throw new Error(
      "No .env.local file found. In hosted environments, provision the new private-key secret in the server secret manager before rotating.",
    );
  }
  contents = setEnvFileValue(contents, name, value);
  const temporaryPath = ".env.local.support-ecc-rotation-tmp";
  writeFileSync(temporaryPath, contents, { mode: 0o600 });
  renameSync(temporaryPath, ".env.local");
  process.env[name] = value;
}

async function main() {
  config({ path: ".env.local", override: true });
  const supabase = createServerSupabaseClient();
  await assertSupportEccKeyManagementSchema(supabase);
  const active = await ensureActiveSupportEccKeyRecord(supabase);
  await loadSupportEccKeyring(supabase);
  const records = await listSupportEccKeyRecords(supabase);
  const prepared = records.filter((record) => record.status === "prepared");
  if (prepared.length > 1) {
    throw new Error("More than one prepared support ECC key exists; resolve staged records before rotating.");
  }

  if (!process.argv.includes("--yes")) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error("Run rotation from an interactive terminal, or pass --yes after preparing the maintenance window.");
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question(
        "Stop app instances/jobs, back up .env.local, and keep all existing support ECC keys. Type ROTATE to stage and activate the next key: ",
      );
      if (answer.trim() !== "ROTATE") throw new Error("Support ECC key rotation cancelled.");
    } finally {
      prompt.close();
    }
  }

  let targetVersion: string;
  if (prepared[0]) {
    targetVersion = prepared[0].keyVersion;
    resolveSupportEccKeyRecord(prepared[0]);
  } else {
    const next = nextKeyVersion(records);
    const pair = generateSupportEccKeyPair();
    persistLocalSecret(next.envName, encodeSupportEccPrivateKey(pair.privateScalar));
    await registerSupportEccKeyRecord(supabase, pair, {
      keyVersion: next.version,
      privateSecretReference: next.envName,
      status: "prepared",
    });
    targetVersion = next.version;
  }

  if (active.keyVersion === targetVersion) {
    console.log(`${targetVersion} is already active; no rotation is needed.`);
    return;
  }

  await activateSupportEccKeyVersion(supabase, targetVersion);
  console.log(`Support ECC key rotation to ${targetVersion} completed.`);
  console.log("The previous key is retired, not deleted. Keep its private-key secret to decrypt existing messages.");
  console.log("Restart app instances after provisioning the new server-side secret.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
