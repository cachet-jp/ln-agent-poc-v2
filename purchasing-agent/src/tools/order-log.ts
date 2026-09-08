import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readOpenOrderLog } from "../lib/order-log.js";
import { withErrorHandler } from "../lib/tool-helpers.js";

export function registerOrderLogTools(server: McpServer): void {
  server.tool(
    "purchase_order_log",
    "List purchases that have not been delivered yet, from the local purchase-order log (provider, " +
      "invoice/order ids, payment status, sats paid), plus raw Cashu melts. Use this FIRST to recover an " +
      "in-flight order after a restart, crash, or lost context. Delivered orders are left out on purpose. " +
      "Gift codes are never stored in the log; re-fetch an undelivered order's code from the provider with " +
      "its ids (bitrefill_order_status / usebitcoin_wait_for_fulfillment).",
    {
      limit: z
        .number()
        .int()
        .positive()
        .max(200)
        .default(20)
        .describe("Max entries to return, newest last (default 20)"),
    },
    async ({ limit }) =>
      withErrorHandler(async () => {
        const entries = await readOpenOrderLog(limit);
        return { count: entries.length, entries };
      }),
  );
}
