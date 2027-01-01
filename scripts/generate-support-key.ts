import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { format: "der", type: "pkcs8" },
  publicKeyEncoding: { format: "der", type: "spki" },
});

console.log(`SUPPORT_ECC_PRIVATE_KEY_B64=${Buffer.from(privateKey).toString("base64")}`);
