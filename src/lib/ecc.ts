export type EllipticCurve = {
  p: bigint;
  a: bigint;
  b: bigint;
  generator: EllipticPoint;
};

export type EllipticPoint = { x: bigint; y: bigint } | null;

export const P256_CURVE: EllipticCurve = {
  p: BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff"),
  a: BigInt("0xffffffff00000001000000000000000000000000fffffffffffffffffffffffc"),
  b: BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"),
  generator: {
    x: BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
    y: BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"),
  },
};

export const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

type JacobianPoint = { x: bigint; y: bigint; z: bigint };

function mod(value: bigint, modulus: bigint): bigint {
  const remainder = value % modulus;
  return remainder < 0n ? remainder + modulus : remainder;
}

export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (exponent < 0n || modulus <= 0n) throw new RangeError("Invalid modular exponentiation input.");
  let result = 1n;
  let value = mod(base, modulus);
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * value) % modulus;
    value = (value * value) % modulus;
    power >>= 1n;
  }
  return result;
}

export function modInverse(value: bigint, modulus: bigint): bigint {
  let oldR = mod(value, modulus);
  let r = modulus;
  let oldS = 1n;
  let s = 0n;

  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
  }
  if (oldR !== 1n) throw new RangeError("The value has no modular inverse.");
  return mod(oldS, modulus);
}

export function randomScalar(order: bigint): bigint {
  if (order <= 1n) throw new RangeError("The group order must be greater than one.");
  const bitLength = order.toString(2).length;
  const bytes = new Uint8Array(Math.ceil(bitLength / 8));
  const excessBits = bytes.length * 8 - bitLength;

  while (true) {
    globalThis.crypto.getRandomValues(bytes);
    if (excessBits) bytes[0] &= 0xff >>> excessBits;
    let scalar = 0n;
    for (const byte of bytes) scalar = (scalar << 8n) | BigInt(byte);
    if (scalar > 0n && scalar < order) return scalar;
  }
}

export function isOnCurve(curve: EllipticCurve, point: EllipticPoint): boolean {
  if (!point) return true;
  const { p } = curve;
  if (point.x < 0n || point.x >= p || point.y < 0n || point.y >= p) return false;
  return mod(point.y * point.y, p) === mod(point.x * point.x * point.x + curve.a * point.x + curve.b, p);
}

export function pointAdd(
  curve: EllipticCurve,
  left: EllipticPoint,
  right: EllipticPoint,
): EllipticPoint {
  if (!isOnCurve(curve, left) || !isOnCurve(curve, right)) {
    throw new RangeError("Cannot add a point that is not on the curve.");
  }
  if (!left) return right;
  if (!right) return left;

  const { p } = curve;
  if (left.x === right.x && mod(left.y + right.y, p) === 0n) return null;

  const slope =
    left.x === right.x && left.y === right.y
      ? mod((3n * left.x * left.x + curve.a) * modInverse(2n * left.y, p), p)
      : mod((right.y - left.y) * modInverse(right.x - left.x, p), p);
  const x = mod(slope * slope - left.x - right.x, p);
  const y = mod(slope * (left.x - x) - left.y, p);
  return { x, y };
}

function jacobianDouble(curve: EllipticCurve, point: JacobianPoint): JacobianPoint {
  const { p } = curve;
  if (point.z === 0n || point.y === 0n) return { x: 0n, y: 1n, z: 0n };

  const xx = mod(point.x * point.x, p);
  const yy = mod(point.y * point.y, p);
  const yyyy = mod(yy * yy, p);
  const zz = mod(point.z * point.z, p);
  const s = mod(2n * mod((point.x + yy) * (point.x + yy) - xx - yyyy, p), p);
  const m = mod(3n * xx + curve.a * mod(zz * zz, p), p);
  const x = mod(m * m - 2n * s, p);
  const y = mod(m * (s - x) - 8n * yyyy, p);
  const z = mod((point.y + point.z) * (point.y + point.z) - yy - zz, p);
  return { x, y, z };
}

function jacobianAdd(
  curve: EllipticCurve,
  left: JacobianPoint,
  right: JacobianPoint,
): JacobianPoint {
  const { p } = curve;
  if (left.z === 0n) return right;
  if (right.z === 0n) return left;

  const z1z1 = mod(left.z * left.z, p);
  const z2z2 = mod(right.z * right.z, p);
  const u1 = mod(left.x * z2z2, p);
  const u2 = mod(right.x * z1z1, p);
  const s1 = mod(left.y * right.z * z2z2, p);
  const s2 = mod(right.y * left.z * z1z1, p);
  if (u1 === u2) {
    return s1 === s2 ? jacobianDouble(curve, left) : { x: 0n, y: 1n, z: 0n };
  }

  const h = mod(u2 - u1, p);
  const i = mod((2n * h) * (2n * h), p);
  const j = mod(h * i, p);
  const r = mod(2n * (s2 - s1), p);
  const v = mod(u1 * i, p);
  const x = mod(r * r - j - 2n * v, p);
  const y = mod(r * (v - x) - 2n * s1 * j, p);
  const z = mod(((left.z + right.z) * (left.z + right.z) - z1z1 - z2z2) * h, p);
  return { x, y, z };
}

function toAffine(curve: EllipticCurve, point: JacobianPoint): EllipticPoint {
  if (point.z === 0n) return null;
  const inverseZ = modInverse(point.z, curve.p);
  const inverseZ2 = mod(inverseZ * inverseZ, curve.p);
  return {
    x: mod(point.x * inverseZ2, curve.p),
    y: mod(point.y * inverseZ2 * inverseZ, curve.p),
  };
}

export function scalarMultiply(
  curve: EllipticCurve,
  scalar: bigint,
  point: EllipticPoint = curve.generator,
): EllipticPoint {
  if (scalar < 0n) throw new RangeError("The scalar must not be negative.");
  if (!isOnCurve(curve, point)) throw new RangeError("Cannot multiply a point that is not on the curve.");
  if (scalar === 0n || !point) return null;

  let result: JacobianPoint = { x: 0n, y: 1n, z: 0n };
  let addend: JacobianPoint = { x: point.x, y: point.y, z: 1n };
  let remaining = scalar;
  while (remaining > 0n) {
    if (remaining & 1n) result = jacobianAdd(curve, result, addend);
    addend = jacobianDouble(curve, addend);
    remaining >>= 1n;
  }
  return toAffine(curve, result);
}
