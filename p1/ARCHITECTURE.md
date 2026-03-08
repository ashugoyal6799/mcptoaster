# Architecture: MCP Booklist Server

## Current State of This Project

### Registered MCP Servers (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/ashugoyal/Documents/Sprinto/sprinto"]
    },
    "booklist-server": {
      "command": "node",
      "args": ["/Users/ashugoyal/Documents/Experimentation/mcptoaster/p1/server.js"]
    }
  }
}
```

| Server | What it does |
|---|---|
| `filesystem` | Pre-built MCP server from Anthropic. Exposes tools to read, write, and list files inside the configured directory. |
| `booklist-server` | Our custom server (this project). Exposes the `add_book` tool that appends entries to `booklist.json`. |

### Tools Exposed by `booklist-server`

| Tool | Arguments | What it does |
|---|---|---|
| `add_book` | `title` (string), `author` (string), `year` (integer) | Appends a new book entry to `booklist.json` |

### Current Contents of `booklist.json`

```json
[
  {
    "id": 1,
    "title": "The Pragmatic Programmer",
    "author": "Andrew Hunt",
    "year": 1999
  },
  {
    "id": 2,
    "title": "The Pragmatic Programmer v2",
    "author": "Andrew Hunt v2",
    "year": 1999
  }
]
```

---

## 1. What is MCP?

**Model Context Protocol (MCP)** is an open standard that lets AI assistants communicate with external tools and data sources in a structured, protocol-defined way.

Think of it like a REST API, but instead of a browser or mobile app making HTTP calls, it is an AI agent (like Claude in Cursor) making tool calls. The AI decides *when* to call a tool based on the user's intent, constructs the required arguments, and interprets the response.

Without MCP, an AI can only generate text. With MCP, it can take actions — read files, query databases, call APIs, or in our case, write to a JSON file.

---

## 2. What Exactly Are Cursor, Claude, and Your MCP Server?

This is the most important thing to understand. These three things run in completely different places.

### Claude — The Brain (Anthropic's Cloud)

Claude is an AI model that lives entirely on **Anthropic's servers**, far away from your machine. You never run Claude locally. When you type a message in Cursor, your text is sent over HTTPS to Anthropic's API, Claude processes it, and a response is sent back. Claude itself has no ability to touch your filesystem, run code, or call APIs — it can only generate text.

So how does it add a book to your file? It does not. It just *decides* to and says so in its response.

### Cursor — The Conductor (Local Desktop App)

Cursor is an Electron-based desktop application (like VS Code) running on your machine. It is the middleman between you, Claude, and your local tools. Cursor:
- Sends your chat messages to Claude's API, along with the list of all available tools
- Receives Claude's response, which may include a **tool call decision**
- If Claude says "call `add_book` with these args", Cursor is the one that actually executes that call against your local MCP server
- Sends the tool result back to Claude so it can generate its final reply

Cursor is the only party that has access to your local machine.

### Your MCP Server — The Hands (Local Child Process)

`server.js` runs as a **child process on your OS**, spawned by Cursor. It has full access to your filesystem because it is just a regular Node.js process. It reads and writes `booklist.json` directly. It never talks to Claude or the internet at all — it only communicates with Cursor via stdin/stdout pipes.

### The Full Picture

```
Your Machine (local)                         Anthropic's Cloud
─────────────────────────────────────        ─────────────────
                                             ┌──────────────┐
  ┌──────────┐   HTTPS (chat messages)  ───→ │              │
  │  Cursor  │ ←─── (Claude's response) ───  │    Claude    │
  │  (App)   │                               │  (AI Model)  │
  └────┬─────┘                               └──────────────┘
       │ stdin/stdout (JSON-RPC)
       ↓
  ┌──────────┐
  │server.js │  ← node process, spawned by Cursor
  │  (MCP)   │
  └────┬─────┘
       │ readFileSync / writeFileSync
       ↓
  booklist.json
```

### What each party knows and can do

| | Cursor | Claude | server.js |
|---|---|---|---|
| Runs on | Your machine | Anthropic's cloud | Your machine |
| Can access your files | Yes | No | Yes |
| Knows about MCP tools | Yes (collects from all servers) | Yes (Cursor sends the list via API) | Yes (registers them) |
| Decides to call a tool | No | Yes | No |
| Actually executes the tool call | Yes | No | No |
| Runs the handler code | No | No | Yes |

---

## 2.1 Multiple MCP Servers — How Does Cursor Decide Which Tool to Use?

Short answer: **Cursor does not decide. Cursor sends everything to Claude, and Claude decides.**

### What Cursor does

When you have multiple MCP servers (like `filesystem` and `booklist-server` in your `mcp.json`), Cursor starts all of them as child processes at launch. Before sending your message to Claude, it collects every tool from every running server into one flat list and attaches it to the API request:

```
Your mcp.json has:
  ├── filesystem       → tools: [read_file, write_file, list_directory, ...]
  └── booklist-server  → tools: [add_book]

Cursor sends Claude this combined list on every single message:
  [
    { name: "read_file",       description: "...", inputSchema: {...} },
    { name: "write_file",      description: "...", inputSchema: {...} },
    { name: "list_directory",  description: "...", inputSchema: {...} },
    { name: "add_book",        description: "Add a new book to the booklist", inputSchema: {...} },
    ...
  ]
```

There is no pre-filtering. Cursor does not look at your message and think "this seems like a book question, I'll only send `add_book`". It always sends the full list.

### What Claude does

Claude receives the tool list as part of the API payload and reasons about which tool is appropriate based purely on the tool's `name` and `description`. This is why good descriptions matter — they are the only signal Claude has when choosing a tool.

```
User says:  "Add The Pragmatic Programmer to my list"
Claude sees: 10+ tools from 2 servers in the API payload
Claude thinks: "add_book" has description "Add a new book to the booklist" → matches
Claude responds: call add_book with { title: "...", author: "...", year: ... }
```

```
User says:  "What files are in my project?"
Claude sees: same 10+ tools
Claude thinks: "list_directory" matches → call that instead
```

### Which server actually runs the call?

Once Claude picks a tool by name, Cursor knows which server owns that tool (it built the list from each server, so it remembers the mapping). It routes the `tools/call` JSON-RPC message to the correct server's stdin.

```
Claude says: call "add_book"
Cursor looks up: add_book → booklist-server → sends to that process's stdin

Claude says: call "read_file"
Cursor looks up: read_file → filesystem → sends to that process's stdin
```

### Key takeaway

| Who | Does what |
|---|---|
| `mcp.json` | Declares which servers exist and how to start them |
| Cursor | Starts all servers, collects all tools, sends the full list to Claude in every API call |
| Claude | Reads tool names + descriptions from the API payload, picks the right one |
| Cursor (again) | Routes the call to whichever server owns that tool |

Claude has no idea there are multiple servers — it just sees a flat list of tools and picks the best match.

---

## 3. Project Structure

```
p1/
├── server.js        — The MCP server: tool registration, handler logic, startup
├── booklist.json    — Flat-file data store: a JSON array of book objects
├── package.json     — Project config: ESM module type, SDK and Zod dependencies
└── ARCHITECTURE.md  — This file
```

### Dependencies (`package.json`)

| Package | Role |
|---|---|
| `@modelcontextprotocol/sdk` | Official MCP SDK — provides `McpServer`, `StdioServerTransport`, JSON-RPC handling |
| `zod` | Schema validation library — defines and validates the shape of tool inputs |

The project uses `"type": "module"` (ES modules), which is why imports use `import` syntax and `__dirname` must be reconstructed from `import.meta.url`.

---

## 4. End-to-End Sequence

Each step shows the **direction** (`FROM → TO`), the **channel**, and the **payload or action**.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  ACTORS:  YOU  |  CURSOR  |  ANTHROPIC CLOUD  |  SERVER.JS  |  booklist.json │
└──────────────────────────────────────────────────────────────────────────────┘

STEP 1   YOU → CURSOR
         ─────────────────────────────────────────────────────────────────
         User types: "Add The Pragmatic Programmer by Andrew Hunt, 1999"


STEP 2   CURSOR → ANTHROPIC CLOUD   [HTTPS POST]
         ─────────────────────────────────────────────────────────────────
         Cursor collects tools from all running MCP servers, then sends:

           message : "Add The Pragmatic Programmer..."
           tools   : [
             { name: "add_book",  description: "Add a new book...", inputSchema: {...} },
             { name: "read_file", description: "...",               inputSchema: {...} },
             ...all tools from all servers...
           ]


STEP 3   ANTHROPIC CLOUD → CURSOR   [HTTPS response]
         ─────────────────────────────────────────────────────────────────
         Claude reads message + tool list, matches "add_book" by description,
         and returns a tool call decision (not an execution — just text):

           tool_call: {
             name      : "add_book",
             arguments : { title: "The Pragmatic Programmer",
                           author: "Andrew Hunt",
                           year: 1999 }
           }


STEP 4   CURSOR → SERVER.JS   [JSON-RPC 2.0 over stdin pipe]
         ─────────────────────────────────────────────────────────────────
         Cursor looks up which process owns "add_book" → booklist-server.
         Writes this message to that process's stdin:

           {
             "jsonrpc" : "2.0",
             "id"      : 1,
             "method"  : "tools/call",
             "params"  : {
               "name"      : "add_book",
               "arguments" : { "title": "...", "author": "...", "year": 1999 }
             }
           }


         ┌── inside SERVER.JS ────────────────────────────────────────────┐
         │                                                                │
         │  4a.  StdioServerTransport                                     │
         │       Reads raw bytes from stdin, splits on newline,           │
         │       parses JSON-RPC into a message object.                   │
         │                              │                                 │
         │                              ▼                                 │
         │  4b.  McpServer                                                │
         │       Receives the message. Looks up "add_book" in its         │
         │       internal tool registry (built at startup via             │
         │       registerTool). Finds the handler.                        │
         │                              │                                 │
         │                              ▼                                 │
         │  4c.  Zod validation                                           │
         │       Parses arguments against inputSchema:                    │
         │         { title: z.string(), author: z.string(),               │
         │           year: z.number().int() }                             │
         │       ✓ valid   → proceeds to handler                         │
         │       ✗ invalid → returns error, handler never runs           │
         │                              │                                 │
         │                              ▼                                 │
         │  4d.  add_book handler invoked                                 │
         │       Receives validated args: { title, author, year }         │
         │                                                                │
         └────────────────────────────────────────────────────────────────┘


STEP 5   SERVER.JS → booklist.json   [readFileSync]
         ─────────────────────────────────────────────────────────────────
         Handler reads the entire file into memory → parses JSON array.


STEP 6   SERVER.JS (internal)
         ─────────────────────────────────────────────────────────────────
         Appends new entry to the array:
           { id: books.length + 1, title, author, year }


STEP 7   SERVER.JS → booklist.json   [writeFileSync]
         ─────────────────────────────────────────────────────────────────
         Writes the updated array back to disk (pretty-printed, 2-space indent).


STEP 8   SERVER.JS → CURSOR   [JSON-RPC 2.0 over stdout pipe]
         ─────────────────────────────────────────────────────────────────
         McpServer serializes handler return value and writes to stdout:

           {
             "jsonrpc" : "2.0",
             "id"      : 1,
             "result"  : {
               "content": [{ "type": "text", "text": "Book added successfully!..." }]
             }
           }


STEP 9   CURSOR → ANTHROPIC CLOUD   [HTTPS POST]
         ─────────────────────────────────────────────────────────────────
         Cursor sends the tool result back to Claude to continue the conversation:

           tool_result: "Book added successfully!..."


STEP 10  ANTHROPIC CLOUD → CURSOR   [HTTPS response]
         ─────────────────────────────────────────────────────────────────
         Claude reads the tool result and generates a natural language reply:

           message: "Done! 'The Pragmatic Programmer' by Andrew Hunt (1999)
                     has been added to your list."


STEP 11  CURSOR → YOU
         ─────────────────────────────────────────────────────────────────
         Cursor displays Claude's final reply in the chat window.
```

### Communication Channel: stdin/stdout

Cursor does not communicate with the MCP server over HTTP or a network socket. Instead, it **spawns `server.js` as a child process** and communicates through stdin/stdout pipes. Every message — in both directions — is a JSON-RPC 2.0 encoded string, newline-delimited.

```
Cursor Process
│
├── stdin  ──→  server.js  (Cursor sends tool calls to the server)
└── stdout ←──  server.js  (server sends results back to Cursor)
```

This is why the server never terminates — `server.connect(transport)` keeps the process alive in a continuous event loop, waiting for messages.

---

## 5. Server Startup Sequence

When Cursor launches, it reads its MCP configuration and spawns each server as a child process. For our server:

1. **Spawn process** — Cursor runs `node server.js` with stdin/stdout pipes open.
2. **Instantiate server** — `new McpServer({ name, version })` creates the server object in memory. Nothing is sent to Cursor yet at this point.
3. **Register tools** — `server.registerTool()` is called, storing `add_book` (description + Zod inputSchema + handler function) in an internal tool registry. The SDK also converts the Zod schema to JSON Schema format for advertising.
4. **Attach transport** — `new StdioServerTransport()` wraps the process's `process.stdin` and `process.stdout` streams.
5. **Connect + handshake** — `server.connect(transport)` sends an MCP `initialize` message to Cursor advertising the server's name, version, and all registered tools. Cursor stores this tool list. The server then enters the event loop, blocking on stdin.

After step 5, the server is idle until a `tools/call` message arrives.

---

## 6. Key Components and Their Roles

### `McpServer`
The central class from `@modelcontextprotocol/sdk`. It manages:
- The internal tool registry (populated by `registerTool`)
- The MCP initialization handshake — advertising capabilities to Cursor when `connect()` is called
- Routing incoming `tools/call` requests to the correct registered handler
- Serializing handler responses back to JSON-RPC and writing them to the transport

### `StdioServerTransport`
Wraps Node.js's `process.stdin` and `process.stdout` into an MCP-compatible transport layer. It handles newline-delimited JSON-RPC framing — splitting the raw byte stream into discrete messages and passing them to `McpServer`.

### `server.registerTool()` vs `server.tool()`
The SDK offers two registration APIs. We use `registerTool` because:

| API | How schema is passed | Works? |
|---|---|---|
| `server.tool(name, z.object(), cb)` | `z.object()` is a Zod *instance*, which `isZodRawShapeCompat()` rejects — it gets treated as annotations, not an input schema. Args arrive as `undefined`. | No |
| `server.registerTool(name, { inputSchema: z.object() }, cb)` | `inputSchema` is an explicit config key — no ambiguity. Args validated and passed correctly. | Yes |

### Zod Schema (`inputSchema`)
The Zod schema serves two purposes simultaneously:
1. **Runtime validation** — When a tool call arrives, the SDK runs `schema.parse(args)` before invoking the handler. If the arguments are wrong (e.g. `year` is a string), the call is rejected before any handler code runs.
2. **JSON Schema descriptor** — The SDK converts the Zod schema to JSON Schema format during the handshake. Cursor includes this in the tool list it sends to Claude, so Claude knows exactly what arguments to provide.

---

## 7. What the JSON-RPC Messages Look Like

**Incoming request (Cursor → server via stdin):**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "add_book",
    "arguments": {
      "title": "The Pragmatic Programmer",
      "author": "Andrew Hunt",
      "year": 1999
    }
  }
}
```

**Outgoing response (server → Cursor via stdout):**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "Book added successfully! \"The Pragmatic Programmer\" by Andrew Hunt (1999) is now #1 in the list."
      }
    ]
  }
}
```

---

## 8. Data Model

`booklist.json` is a plain JSON array. Each entry has four fields:

| Field | Type | Source |
|---|---|---|
| `id` | integer | Auto-incremented: `books.length + 1` |
| `title` | string | From tool call argument |
| `author` | string | From tool call argument |
| `year` | integer | From tool call argument |

The file is read and written synchronously (`readFileSync` / `writeFileSync`) on every call. This is intentionally simple for a learning project — the entire file is loaded into memory, mutated, and flushed back to disk on each operation.

---

## 9. Error Handling

The handler wraps all logic in a `try/catch`:

```js
try {
  // ... read, mutate, write ...
  return { content: [{ type: "text", text: "Book added successfully! ..." }] };
} catch (error) {
  return {
    content: [{ type: "text", text: `Failed to add book: ${error.message}` }],
    isError: true,
  };
}
```

**Why return the error instead of throwing?**

Throwing an uncaught exception inside an MCP handler crashes the tool call at the protocol level — Cursor receives a generic failure with no useful message. By catching and returning `{ isError: true }`, the error message travels back through the normal MCP response path and Claude can read it, understand what went wrong, and surface a meaningful explanation to the user.

The `isError: true` flag is an MCP-level signal that tells Cursor the tool call failed, even though the JSON-RPC response itself is technically successful. Without it, even an error message looks like a normal successful response to Cursor.

