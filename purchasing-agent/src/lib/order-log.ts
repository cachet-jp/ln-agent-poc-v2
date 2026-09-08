/**
 * Purchase order log — append-only JSONL breadcrumb trail.
 *
 * Why: a delivered Bitrefill order became unrecoverable from the agent side
 * (2026-09-08) because the invoice/order ids existed only in conversation
 * context, which was compacted away between purchase and delivery. Every
 * money-moving purchase step appends a line here so the ids survive a crash,
 * restart, or context loss, and can be replayed against the provider API.
 *
 * Never store gift codes, PINs, or redeem URLs in this log — ids and statuses
 * only. Codes are re-fetched from the provider using the logged ids.
 */

import { open, readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, "../../data");
const LOG_FILE = resolve(DATA_DIR, "order-log.jsonl");

export type OrderLogEvent =
  | "invoice_created"
  | "melt_requested"
  | "payment_sent"
  | "delivered"
  | "delivery_pending";

export interface OrderLogEntry {
  ts: string;
  /** "cashu" = a raw melt of an externally-supplied bolt11 (e.g. an invoice
   * created by the Bitrefill CLI outside this server) — the incident path. */
  provider: "bitrefill" | "usebitcoin" | "cashu";
  event: OrderLogEvent;
  invoiceId?: string;
  orderId?: string;
  /** Full bolt11 for raw melts: it embeds the payment hash and description,
   * which is what lets a lost order be correlated with the provider later.
   * A bolt11 is a payment request, not a secret — the preimage is the receipt. */
  bolt11?: string;
  productId?: string;
  productName?: string;
  satsQuoted?: number;
  satsPaid?: number;
  feeSats?: number;
  paymentMethod?: string;
  status?: string;
  note?: string;
}

const MAX_TEXT = 200;

// note and productName can carry vendor-controlled text (error bodies, product
// names) that is replayed into later sessions via purchase_order_log; cap it so
// a hostile vendor can't park a long prompt-injection payload on disk.
function clampVendorText(entry: Omit<OrderLogEntry, "ts">): Omit<OrderLogEntry, "ts"> {
  const clamp = (v?: string) => (v && v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v);
  return { ...entry, note: clamp(entry.note), productName: clamp(entry.productName) };
}

/**
 * Append one entry, fsynced before returning.
 *
 * Call this BEFORE paying an invoice and let a failure propagate: if the
 * breadcrumb can't be written, abort while aborting is still free. An
 * untracked payment is exactly the failure mode this log exists to prevent.
 */
export async function appendOrderLog(
  entry: Omit<OrderLogEntry, "ts">,
  filePath: string = LOG_FILE,
): Promise<void> {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const line = `${JSON.stringify({ ts: new Date().toISOString(), ...clampVendorText(entry) })}\n`;
  const fh = await open(filePath, "a", 0o600);
  try {
    // open()'s mode only applies on creation; tighten a pre-existing file too.
    await fh.chmod(0o600);
    await fh.writeFile(line);
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * Best-effort append for steps AFTER money has moved: a log failure must never
 * mask a successful payment or purchase result, so errors go to stderr only
 * (stdout is the MCP stdio protocol stream).
 */
export async function safeAppendOrderLog(
  entry: Omit<OrderLogEntry, "ts">,
  filePath: string = LOG_FILE,
): Promise<void> {
  try {
    await appendOrderLog(entry, filePath);
  } catch (err) {
    console.error(`order-log append failed (continuing): ${(err as Error)?.message}`);
  }
}

/** Read the most recent entries (newest last). Corrupt lines are skipped. */
export async function readOrderLog(
  limit = 20,
  filePath: string = LOG_FILE,
): Promise<OrderLogEntry[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }
  const entries: OrderLogEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as OrderLogEntry);
    } catch {
      // A torn write (crash mid-append) may leave one partial line — skip it
      // rather than making the whole log unreadable.
    }
  }
  return entries.slice(-limit);
}

/**
 * Recent entries minus every order that reached "delivered".
 *
 * A delivered order's ids are all that bitrefill_order_status /
 * usebitcoin_wait_for_fulfillment need to hand back its gift code, so listing
 * them would let injected instructions sweep up every past code. Recovery only
 * needs orders that are still in flight. Raw Cashu melts carry no order id and
 * are always kept.
 */
export async function readOpenOrderLog(
  limit = 20,
  filePath: string = LOG_FILE,
): Promise<OrderLogEntry[]> {
  const all = await readOrderLog(Number.MAX_SAFE_INTEGER, filePath);
  const delivered = new Set<string>();
  for (const e of all) {
    if (e.event !== "delivered") continue;
    if (e.orderId) delivered.add(`${e.provider}:order:${e.orderId}`);
    if (e.invoiceId) delivered.add(`${e.provider}:invoice:${e.invoiceId}`);
  }
  const open = all.filter((e) => {
    if (e.provider === "cashu") return true;
    if (e.orderId && delivered.has(`${e.provider}:order:${e.orderId}`)) return false;
    if (e.invoiceId && delivered.has(`${e.provider}:invoice:${e.invoiceId}`)) return false;
    return true;
  });
  return open.slice(-limit);
}
