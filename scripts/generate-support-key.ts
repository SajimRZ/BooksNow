import { P256_ORDER, randomScalar } from "../src/lib/ecc";

const scalar = randomScalar(P256_ORDER);
const scalarHex = scalar.toString(16).padStart(64, "0");

console.log(`SUPPORT_ECC_PRIVATE_KEY_B64=${Buffer.from(scalarHex, "hex").toString("base64")}`);
