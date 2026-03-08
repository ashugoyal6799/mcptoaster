/**
 * MCP Booklist Server
 *
 * This is a Model Context Protocol (MCP) server. MCP is an open standard that
 * lets AI assistants (like Claude in Cursor) call external tools — similar to
 * how a browser extension can access your filesystem.
 *
 * This server exposes one tool: `add_book`
 * When Claude calls this tool, the server appends a new book to booklist.json.
 *
 * Communication happens over stdin/stdout — Cursor launches this file as a
 * child process and sends JSON-RPC messages back and forth through the pipes.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// __dirname doesn't exist in ES modules, so we reconstruct it from import.meta.url
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Path to the JSON file that stores the book list
const BOOKLIST_PATH = path.join(__dirname, "booklist.json");

/**
 * Read the current book list from disk.
 * Returns an empty array if the file doesn't exist or is malformed.
 */
function readBookList() {
  const raw = fs.readFileSync(BOOKLIST_PATH, "utf-8");
  return JSON.parse(raw);
}

/**
 * Write the updated book list back to disk.
 * Using null + 2 as arguments to JSON.stringify formats the output with 2-space indentation,
 * making the file human-readable.
 */
function writeBookList(books) {
  fs.writeFileSync(BOOKLIST_PATH, JSON.stringify(books, null, 2), "utf-8");
}

// ─── Create the MCP Server ────────────────────────────────────────────────────
//
// McpServer is the main class from the SDK. You give it a name and version,
// which get advertised to the client (Cursor) during the handshake.

const server = new McpServer({
  name: "booklist-server",
  version: "1.0.0",
});

// ─── Register the `add_book` Tool ────────────────────────────────────────────
//
// server.registerTool() is the modern API (v1.x+). It takes three arguments:
//   1. Tool name     — the identifier Claude uses to call it
//   2. Config object — holds description + inputSchema (a z.object())
//   3. Handler       — an async function that runs when the tool is called
//
// We use registerTool instead of server.tool() because server.tool() treats
// a z.object() as "annotations" rather than as an input schema (SDK quirk),
// causing all arguments to arrive as undefined.
//
// Zod is a schema validation library. It ensures that whatever Claude passes in
// actually matches the shape we expect before we try to use it.

server.registerTool(
  "add_book",

  {
    description: "Add a new book to the booklist",
    // inputSchema must be a z.object() — its shape drives both validation
    // and the JSON Schema that Cursor uses to know what arguments to send.
    inputSchema: z.object({
      title: z.string().describe("The title of the book"),
      author: z.string().describe("The author of the book"),
      year: z.number().int().describe("The publication year of the book"),
    }),
  },

  // Handler: this runs every time Claude calls `add_book`
  async ({ title, author, year }) => {
    try {
      const books = readBookList();

      // Build the new book entry with a simple auto-incremented ID
      const newBook = {
        id: books.length + 1,
        title,
        author,
        year,
      };

      books.push(newBook);
      writeBookList(books);

      // The return value must be an MCP content response.
      // `type: "text"` means we're returning a plain text message back to Claude.
      return {
        content: [
          {
            type: "text",
            text: `Book added successfully! "${title}" by ${author} (${year}) is now #${newBook.id} in the list.`,
          },
        ],
      };
    } catch (error) {
      // Return the error as a text response so Claude can surface it
      // instead of the tool silently failing.
      return {
        content: [
          {
            type: "text",
            text: `Failed to add book: ${error.message}`,
          },
        ],
        isError: true,
      };
    }
  },
);

// ─── Start the Server ─────────────────────────────────────────────────────────
//
// StdioServerTransport connects the server to stdin/stdout.
// This is how Cursor communicates with the server — it launches this file as
// a subprocess and sends MCP messages through the pipes.
//
// server.connect() starts the event loop and keeps the process alive,
// listening for incoming tool calls.

const transport = new StdioServerTransport();
await server.connect(transport);
