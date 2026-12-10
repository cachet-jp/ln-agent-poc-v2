import { describe, it, expect } from "vitest";
import { decodeBolt11Sats, decodeBolt11PaymentHash } from "./bolt11-amount.js";

describe("decodeBolt11Sats", () => {
  describe("multiplier scaling", () => {
    it("decodes m (milli) — 1m = 100,000 sats", () => {
      expect(decodeBolt11Sats("lnbc1m1qpadding")).toBe(100_000);
      expect(decodeBolt11Sats("lnbc20m1qpadding")).toBe(2_000_000);
    });

    it("decodes u (micro) — 1u = 100 sats", () => {
      expect(decodeBolt11Sats("lnbc1u1qpadding")).toBe(100);
      expect(decodeBolt11Sats("lnbc50u1qpadding")).toBe(5_000);
    });

    it("decodes n (nano) — 10n = 1 sat", () => {
      expect(decodeBolt11Sats("lnbc10n1qpadding")).toBe(1);
      expect(decodeBolt11Sats("lnbc50000n1qpadding")).toBe(5_000);
    });

    it("decodes p (pico) — 10000p = 1 sat", () => {
      expect(decodeBolt11Sats("lnbc10000p1qpadding")).toBe(1);
      expect(decodeBolt11Sats("lnbc500000000p1qpadding")).toBe(50_000);
    });

    it("decodes bare amount as BTC — 1 = 100M sats", () => {
      expect(decodeBolt11Sats("lnbc11qpadding")).toBe(100_000_000);
    });
  });

  describe("prefix support", () => {
    it("accepts mainnet (bc), testnet (tb), signet (tbs), regtest (bcrt)", () => {
      expect(decodeBolt11Sats("lnbc1u1qx")).toBe(100);
      expect(decodeBolt11Sats("lntb1u1qx")).toBe(100);
      expect(decodeBolt11Sats("lntbs1u1qx")).toBe(100);
      expect(decodeBolt11Sats("lnbcrt1u1qx")).toBe(100);
    });

    it("is case-insensitive (BOLT 11 allows uppercase HRP for QR alphanumeric mode)", () => {
      expect(decodeBolt11Sats("LNBC1U1QPADDING")).toBe(100);
      expect(decodeBolt11Sats("LnBc50N1qPaDdInG")).toBe(5);
    });
  });

  describe("rejection cases", () => {
    it("throws on empty string", () => {
      expect(() => decodeBolt11Sats("")).toThrow(/empty/);
    });

    it("throws when no bech32 separator present", () => {
      expect(() => decodeBolt11Sats("lnbcfoo")).toThrow(/separator/);
    });

    it("throws on unsupported prefix", () => {
      expect(() => decodeBolt11Sats("lnxx1u1qpadding")).toThrow(/unrecognized prefix/);
    });

    it("throws on any-amount invoice (no amount field)", () => {
      expect(() => decodeBolt11Sats("lnbc1qpadding")).toThrow(/no amount/);
    });

    it("throws on sub-satoshi amount (1n = 0.1 sats)", () => {
      expect(() => decodeBolt11Sats("lnbc1n1qpadding")).toThrow(/sub-satoshi/);
    });

    it("throws on amount with leading zero", () => {
      expect(() => decodeBolt11Sats("lnbc01u1qpadding")).toThrow(/invalid amount/);
    });

    it("throws on non-numeric amount", () => {
      expect(() => decodeBolt11Sats("lnbcabc1qpadding")).toThrow(/invalid amount/);
    });

    it("throws on amounts past 2^53 that lose double precision (guard-bypass defense)", () => {
      // 90071992547409m * 100_000 sats ≈ 9.0e18 — beyond MAX_SAFE_INTEGER, so the
      // double rounds and could be coerced to equal an expected amount. Must reject.
      expect(() => decodeBolt11Sats("lnbc90071992547409m1qpadding")).toThrow(
        /safe integer range/,
      );
    });
  });

  describe("realistic sample", () => {
    it("decodes a typical vendor invoice (Kyash ¥500 ≈ 5,000 sats encoded as 50000n)", () => {
      expect(decodeBolt11Sats("lnbc50000n1pjexample")).toBe(5_000);
    });
  });
});

describe("decodeBolt11PaymentHash", () => {
  // Test vector from the BOLT 11 spec ("Please make a donation of any amount
  // using payment_hash 0001020304... to me @03e7156ae3...").
  const SPEC_INVOICE =
    "lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql";
  const SPEC_HASH = "0001020304050607080900010203040506070809000102030405060708090102";

  it("extracts the payment hash from the spec vector", () => {
    expect(decodeBolt11PaymentHash(SPEC_INVOICE)).toBe(SPEC_HASH);
  });

  it("accepts the all-uppercase form", () => {
    expect(decodeBolt11PaymentHash(SPEC_INVOICE.toUpperCase())).toBe(SPEC_HASH);
  });

  it("rejects a corrupted invoice via the bech32 checksum", () => {
    const corrupted = SPEC_INVOICE.replace("pp5qqqsyqcyq5rqwz", "pp5qqqsyqcyq5rqwy");
    expect(() => decodeBolt11PaymentHash(corrupted)).toThrow(/checksum/);
  });

  it("rejects mixed case", () => {
    expect(() => decodeBolt11PaymentHash("Ln" + SPEC_INVOICE.slice(2))).toThrow(/mixed case/);
  });

  it("rejects an invoice without a separator", () => {
    expect(() => decodeBolt11PaymentHash("lnbc")).toThrow(/separator/);
  });
});
