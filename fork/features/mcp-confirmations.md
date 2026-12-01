# MCP confirmations with a form

An MCP server can stop a tool call to ask the user something (an MCP elicitation). Upstream shows
an approval card only when Approve can fill the server's form by itself: a choice with an
`accept`/`approve`/`once` value, a "remember" flag, or nothing to fill. Any other form, such as
the required `confirmed: boolean` Nexus asks before deleting, is cancelled without being shown,
and the server reads that as "the user said no".

The fork asks those forms in the composer like an AskUserQuestion: one question per field, the
server's message on the first one, yes/no fields as Yes and No. The answers become the reply's
content; a reply missing a required field is sent as cancel.

## Where

- `apps/server/src/provider/forkMcpElicitationForm.ts` turns the form into questions with the
  parser the ACP providers already use (`provider-acp/server/elicitationForm.ts`), so every
  provider asks the same form the same way.
- Claude (`ClaudeAdapterV2.ts`) and Codex (`CodexAdapterV2.ts`) call it where upstream cancels.
  Codex asks even in Full access: a form needs a person's answer, not an approval.
- ACP providers (Cursor, Grok, Kiro and the rest) already asked forms upstream.

## Limits

- URL elicitations (the server asks to open a page) are still cancelled.
- Fields the parser cannot ask (objects, nested arrays) make the whole form unaskable, and it is
  cancelled as before.
