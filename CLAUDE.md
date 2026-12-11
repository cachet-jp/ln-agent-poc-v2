# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

Bitcoin Lightning 決済で商品を購入する MCP エージェント。主要コンポーネントは `purchasing-agent/` ディレクトリに全て入っています。

**Stack**: TypeScript (Node 22.12+), pnpm, MCP SDK (`@modelcontextprotocol/sdk`), `@cashu/cashu-ts`, Playwright (V-Preca inquiry のみ), `zod`, `vitest`.

## Layout

- `purchasing-agent/` — MCP サーバー本体。ツール実装・ウォレット連携・V-Preca 照会のブラウザ自動化すべて。
- `.claude/commands/` — Claude Code の slash-command SKILL。`/cashu-purchase` `/auto-purchase` `/cashu-manage` `/bitrefill-purchase` `/vpreca-inquiry`。
- `skills/` — Agent Skills 形式 (`SKILL.md` + frontmatter)。goose などがモデル側の判断で読む。現在 `vpreca-inquiry`。`~/.claude/skills/` と `~/.agents/skills/` から symlink して使う。`.claude/commands/` と内容が重複するものは両方直す。

## Common Commands

```bash
cd purchasing-agent
pnpm install
pnpm run lint     # type-check src/ and scripts/
pnpm test         # vitest run
pnpm dev          # tsx src/server.ts (MCP stdio server)
```

## Architecture Notes

- All Lightning payments go through Cashu melt — `payBolt11(bolt11)` in `src/lib/payment-strategy.ts` is the single dispatch point; tools must never call Cashu directly.
- **Tool files** (`src/tools/*.ts`) only register MCP tools and delegate to `lib/` helpers.
- **Config** (`src/lib/config.ts`) uses zod; all env vars documented in `.env.example`. Add new vars both places.
- **Spend guardrails**: `MAX_SPEND_JPY` for gift-card purchases, `CASHU_MAX_BALANCE_SATS` for ecash top-ups. Never bypass these.
- **UseBitcoin** uses the REST API (`src/lib/usebitcoin-api.ts`), not browser automation.
- **V-Preca inquiry** is the only flow that drives Playwright (against Lifecard's card-inquiry page).
- Top up Cashu via `cashu_create_invoice` + `cashu_claim_invoice` (any LN wallet pays the invoice).

## Key Constraints

- Secrets live in `.env`, never committed. `.env.example` is the canonical list.
- MCP responses: use `src/lib/tool-helpers.ts` helpers (`jsonResponse`, `errorResponse`, `withErrorHandler`) when feasible; existing UseBitcoin tools keep per-tool prefixes so they don't use the helper.
- Playwright sessions are saved under `purchasing-agent/storage-state/` and are user-private — never commit.
- On a fulfilled purchase, **do not log the gift code or redeem URL**. Errors should not `JSON.stringify(order)` when the payload can contain a code.

## Testing

- `pnpm test` runs the full vitest suite.
- When adding a tool, prefer mocking the network boundary (fetch, MCP) rather than mocking the wallet layer.

## Coding Conventions

- No comments narrating WHAT the code does. Keep only non-obvious WHY (e.g. bech32 uppercase for QR alphanumeric mode).
- Prefer editing existing files over adding new ones.
- One zod schema per MCP tool parameter set. Keep them close to the tool definition.
- Return raw `fields[]` from fulfilled orders so callers can render labels; the "primary / secondary code" abstraction is a convenience, not a contract.
