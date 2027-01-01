import { randomScalar } from "../src/lib/ecc";

const order = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const scalar = randomScalar(order);
const scalarHex = scalar.toString(16).padStart(64, "0");

console.log(`SUPPORT_ECC_PRIVATE_KEY_B64=${Buffer.from(scalarHex, "hex").toString("base64")}`);
