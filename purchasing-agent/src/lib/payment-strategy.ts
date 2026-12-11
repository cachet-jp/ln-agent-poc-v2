import { createHash } from "node:crypto";
import { meltTokens } from "./cashu-client.js";
import { decodeBolt11Sats, decodeBolt11PaymentHash } from "./bolt11-amount.js";

export type PaymentMethod = "cashu";

export interface PayBolt11Result {
  preimage: string;
  amount: number;
  txid: string;
  method: PaymentMethod;
  fee?: number;
}

/**
 * Pay a BOLT11 Lightning invoice via the Cashu mint (melt).
 *
 * `expectedSats`: when provided, decode the invoice's HRP and refuse to pay
 * if the encoded sats don't match exactly. Vendor-supplied invoices MUST pass
 * this — without it, a compromised vendor or MITM can return an inflated
 * invoice and have it paid silently. User-paste flows (where the user IS the
 * source of truth for the invoice) may omit it.
 *
 * A missing preimage is passed through as "" and callers that need proof of
 * payment must refuse it. Honest mints omit it too (e.g. when payer and payee
 * share the mint and it settles internally), and a rogue mint (any mint a
 * received token pointed at can be picked to pay) can fake success simply by
 * omitting it, so "" is never proof of payment.
 *
 * cashu-ts 4.x already replaces a preimage that doesn't match the invoice with
 * null, so a forged preimage arrives here as "" rather than as a mismatch. The
 * hash check below is a second layer in case that library behavior changes.
 */
export async function payBolt11(
  bolt11: string,
  _method: PaymentMethod = "cashu",
  expectedSats?: number,
): Promise<PayBolt11Result> {
  if (expectedSats !== undefined) {
    const encoded = decodeBolt11Sats(bolt11);
    if (encoded !== expectedSats) {
      throw new Error(
        `bolt11 amount mismatch: expected ${expectedSats} sats, invoice encodes ${encoded} sats — refusing to pay`,
      );
    }
  }
  // Decode before melting so a malformed invoice fails before proofs are spent.
  const paymentHash = decodeBolt11PaymentHash(bolt11);

  const result = await meltTokens(bolt11);
  if (!result.paid) {
    throw new Error("Cashu melt failed — mint could not pay the Lightning invoice");
  }

  const preimage = result.preimage ?? "";
  if (preimage !== "") {
    const valid =
      /^[0-9a-f]{64}$/i.test(preimage) &&
      createHash("sha256").update(Buffer.from(preimage, "hex")).digest("hex") === paymentHash;
    if (!valid) {
      throw new Error(
        "Mint reported the invoice as PAID, but its preimage does not match the invoice's payment hash — " +
          "payment is unproven. The ecash used for this melt has been spent at that mint.",
      );
    }
  }

  return {
    preimage,
    amount: result.amount,
    txid: "",
    method: "cashu",
    fee: result.fee,
  };
}
