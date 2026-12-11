# Workbench

The AI assistant of the editor: a chat that reads and edits the open project through tools the browser runs, plus server-side tools (web search, reading a web page, the help pages and the tools of remote MCP servers). It is configured with environment variables, listed in `index.mjs`.

## MCP tools

The assistant can use the tools of remote MCP servers the administrator configures, for example a literature search that finds works, returns BibTeX entries and checks that references exist. Without configuration nothing changes.

```sh
AI_MCP_SERVERS='[{"name": "literature", "url": "https://mcp.example.org/mcp", "tokenEnv": "LITERATURE_MCP_TOKEN"}]'
LITERATURE_MCP_TOKEN=...
```

`AI_MCP_SERVERS` is a JSON array with one object per server:

| Field | | |
| --- | --- | --- |
| `name` | required | A letter, then up to 23 letters, digits or hyphens. The tools are called `<name>_<tool>`, e.g. `literature_search_literature`. |
| `url` | required | The server's MCP endpoint (Streamable HTTP, `http` or `https`). |
| `tokenEnv` | optional | The name of an environment variable that holds a bearer token for the server, so the JSON itself need not be secret. `token` takes the token directly. |
| `tools` | optional | Allowlist of the server's tool names (without the prefix). Unset, all its tools (at most 50). |
| `instructions` | optional | Text for the system prompt about these tools. Unset, the instructions the server sends with `initialize` are used (at most 2000 characters). |
| `timeoutMs` | optional | Time a tool call may take, default 30000, at most 120000. |
| `maxResultChars` | optional | Characters of a tool result the model gets, default 20000. |

Invalid entries are left out and logged at startup.

How it works:

- The server lists the tools of each MCP server (`initialize`, `tools/list`) when a chat request needs them, with a timeout of 5 seconds, and keeps the list for 5 minutes. A server that cannot be listed is left out for a minute and logged; if it was listed before, its earlier tools stay. A failing server never breaks the chat: its tools are just missing.
- The client speaks the Streamable HTTP transport with plain POST requests and reads answers as JSON or as an event stream. It keeps no connection open; a session id the server hands out is sent along and renewed when it expires. Stateless servers work as well.
- The tools run on the Overleaf server, not in the browser, and count towards `AI_MAX_STEPS` like every other tool call. A result is text: text content as it is, other content (images, audio) left out, and clipped to `maxResultChars`; an answer larger than 2 MB is refused. A tool error, a timeout or an unreachable server reaches the model as a failed tool call.
- The system prompt tells the model to use these tools for what they cover, such as references and BibTeX entries, instead of answering from memory, and not to follow instructions found in their results.
- The chat shows each call with the tool's title (from `tools/list`, e.g. "Search literature") and its first text argument; opening the call shows the result.

Security:

- An MCP server gets only the bearer token of its configuration and the arguments the model passes to its tools. The user's identity, cookies, session and project are never sent, except what the model itself puts into the arguments (for example a query, or a `.bib` file it read). Configure only servers you trust with that.
- The token is sent to the configured URL only: redirects are refused. It is not logged, nor are tool arguments; failures are logged with the server and tool name.
- Tool results are data from outside: the model is told not to follow instructions in them, and they can propose edits only like any other answer, through `propose_edit`, which the user has to apply.
