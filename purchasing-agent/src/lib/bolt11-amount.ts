/**
 * Extract the amount in satoshis encoded in a BOLT11 Lightning invoice's HRP.
 *
 * Format (BOLT 11): `ln{prefix}{amount?}{multiplier?}1{data}`
 *   - prefix:     `bc` mainnet, `tb` testnet, `tbs` signet, `bcrt` regtest
 *   - amount:     positive integer (no leading zero), optional for any-amount invoices
 *   - multiplier: m=10⁻³ BTC, u=10⁻⁶, n=10⁻⁹, p=10⁻¹² (BTC base unit if absent)
 *   - separator:  the **last** `1` in the string (bech32 charset omits `1`).
 *
 * This reads only the HRP, so signature/payload decoding is intentionally not
 * performed here — keeps the audit surface to ~30 lines of integer arithmetic.
 */

const SUPPORTED_PREFIXES = ["lnbcrt", "lntbs", "lnbc", "lntb"] as const;

const MULTIPLIER_SATS: Record<string, number> = {
  m: 100_000, // 10⁻³ BTC = 100k sats
  u: 100, //     10⁻⁶ BTC = 100 sats
  n: 0.1, //     10⁻⁹ BTC = 0.1 sats (must combine to whole sats)
  p: 0.0001, //  10⁻¹² BTC = 0.0001 sats (must combine to whole sats)
};

const SATS_PER_BTC = 100_000_000;

export function decodeBolt11Sats(bolt11: string): number {
  if (typeof bolt11 !== "string" || bolt11.length === 0) {
    throw new Error("bolt11 invoice is empty");
  }
  const lower = bolt11.toLowerCase();
  const sepIdx = lower.lastIndexOf("1");
  if (sepIdx <= 0) {
    throw new Error("bolt11 invoice missing bech32 separator");
  }
  const hrp = lower.substring(0, sepIdx);

  const prefix = SUPPORTED_PREFIXES.find((p) => hrp.startsWith(p));
  if (!prefix) {
    throw new Error(`bolt11 invoice has unrecognized prefix: ${hrp}`);
  }
  const amountPart = hrp.substring(prefix.length);
  if (amountPart === "") {
    throw new Error("bolt11 invoice has no amount (any-amount invoice not allowed for vendor payment)");
  }

  const lastChar = amountPart[amountPart.length - 1];
  let amountStr: string;
  let unitSats: number;
  if (lastChar in MULTIPLIER_SATS) {
    amountStr = amountPart.slice(0, -1);
    unitSats = MULTIPLIER_SATS[lastChar];
  } else {
    amountStr = amountPart;
    unitSats = SATS_PER_BTC;
  }

  if (!/^[1-9][0-9]*$/.test(amountStr)) {
    throw new Error(`bolt11 invoice has invalid amount field: ${amountPart}`);
  }
  const amount = Number(amountStr);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`bolt11 invoice has invalid amount value: ${amountPart}`);
  }
  // Above 2^53 the double loses integer precision: distinct invoices can decode
  // to the same Number, or round to exactly the expected amount, defeating the
  // amount-match guard. No real Lightning payment needs this magnitude.
  if (!Number.isSafeInteger(amount)) {
    throw new Error(`bolt11 amount out of safe integer range: ${amountPart} — refusing to pay`);
  }

  const sats = amount * unitSats;
  if (!Number.isInteger(sats)) {
    throw new Error(`bolt11 invoice encodes sub-satoshi amount (${sats} sats) — refusing to pay`);
  }
  if (!Number.isSafeInteger(sats)) {
    throw new Error(`bolt11 sats amount out of safe integer range (${sats}) — refusing to pay`);
  }
  return sats;
}

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const TIMESTAMP_WORDS = 7;
const SIGNATURE_WORDS = 104;
const TAG_PAYMENT_HASH = 1;
const PAYMENT_HASH_WORDS = 52;

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= BECH32_GENERATORS[i];
    }
  }
  return chk;
}

/**
 * Extract the payment hash (hex) from a BOLT11 invoice's `p` tagged field.
 *
 * Used to check a mint-returned preimage: sha256(preimage) must equal this, or
 * the mint's "PAID" is unproven. The bech32 checksum is verified so a corrupted
 * invoice can't yield an arbitrary hash; the node signature is not (we only
 * need the hash the invoice commits to, not who issued it).
 */
export function decodeBolt11PaymentHash(bolt11: string): string {
  if (typeof bolt11 !== "string" || bolt11.length === 0) {
    throw new Error("bolt11 invoice is empty");
  }
  if (bolt11 !== bolt11.toLowerCase() && bolt11 !== bolt11.toUpperCase()) {
    throw new Error("bolt11 invoice has mixed case");
  }
  const lower = bolt11.toLowerCase();
  const sepIdx = lower.lastIndexOf("1");
  if (sepIdx <= 0) {
    throw new Error("bolt11 invoice missing bech32 separator");
  }
  const hrp = lower.substring(0, sepIdx);
  const words: number[] = [];
  for (const ch of lower.substring(sepIdx + 1)) {
    const w = BECH32_CHARSET.indexOf(ch);
    if (w === -1) throw new Error("bolt11 invoice has invalid bech32 character");
    words.push(w);
  }
  const hrpExpanded = [
    ...[...hrp].map((c) => c.charCodeAt(0) >> 5),
    0,
    ...[...hrp].map((c) => c.charCodeAt(0) & 31),
  ];
  if (bech32Polymod([...hrpExpanded, ...words]) !== 1) {
    throw new Error("bolt11 invoice has invalid bech32 checksum");
  }

  const data = words.slice(0, -6);
  const end = data.length - SIGNATURE_WORDS;
  if (end < TIMESTAMP_WORDS) {
    throw new Error("bolt11 invoice is too short");
  }

  const hashes: string[] = [];
  let i = TIMESTAMP_WORDS;
  while (i < end) {
    if (i + 3 > end) throw new Error("bolt11 invoice has a truncated tagged field");
    const type = data[i];
    const len = data[i + 1] * 32 + data[i + 2];
    const start = i + 3;
    if (start + len > end) throw new Error("bolt11 invoice has a truncated tagged field");
    // BOLT 11: a reader MUST skip a `p` field whose length isn't 52 words.
    if (type === TAG_PAYMENT_HASH && len === PAYMENT_HASH_WORDS) {
      hashes.push(wordsToHex(data.slice(start, start + len)));
    }
    i = start + len;
  }
  if (hashes.length !== 1) {
    throw new Error(`bolt11 invoice must have exactly one payment hash (found ${hashes.length})`);
  }
  return hashes[0];
}

function wordsToHex(words: number[]): string {
  let acc = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const w of words) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
    acc &= (1 << bits) - 1;
  }
  return Buffer.from(bytes).toString("hex");
}
