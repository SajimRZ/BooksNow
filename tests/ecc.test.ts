import { describe, expect, it } from "vitest";
import { pointAdd, randomScalar, scalarMultiply, type EllipticCurve } from "@/lib/ecc";

const referenceCurve: EllipticCurve = {
  p: 23n,
  a: -2n,
  b: 2n,
  generator: { x: 4n, y: 9n },
};
const p256Curve: EllipticCurve = {
  p: BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff"),
  a: BigInt("0xffffffff00000001000000000000000000000000fffffffffffffffffffffffc"),
  b: BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"),
  generator: {
    x: BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
    y: BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"),
  },
};

describe("reference elliptic-curve arithmetic", () => {
  it("matches the Python lab's point doubling and tripling", () => {
    expect(scalarMultiply(referenceCurve, 2n)).toEqual({ x: 15n, y: 14n });
    expect(scalarMultiply(referenceCurve, 3n)).toEqual({ x: 12n, y: 2n });
  });

  it("derives the same ECDH shared point for both parties", () => {
    const alicePublic = scalarMultiply(referenceCurve, 3n);
    const bobPublic = scalarMultiply(referenceCurve, 6n);

    expect(alicePublic).toEqual({ x: 12n, y: 2n });
    expect(bobPublic).toEqual({ x: 15n, y: 9n });
    expect(scalarMultiply(referenceCurve, 3n, bobPublic)).toEqual({ x: 15n, y: 14n });
    expect(scalarMultiply(referenceCurve, 6n, alicePublic)).toEqual({ x: 15n, y: 14n });
    expect(pointAdd(referenceCurve, alicePublic, bobPublic)).not.toBeNull();
  });

  it("matches the standard P-256 2G point", () => {
    expect(scalarMultiply(p256Curve, 2n)).toEqual({
      x: BigInt("0x7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978"),
      y: BigInt("0x07775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1"),
    });
  });

  it("generates a scalar in the nonzero subgroup range", () => {
    const scalar = randomScalar(23n);
    expect(scalar).toBeGreaterThan(0n);
    expect(scalar).toBeLessThan(23n);
  });
});
