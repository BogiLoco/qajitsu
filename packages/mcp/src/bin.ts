#!/usr/bin/env node
// The QAJitsu MCP server over stdio (REQ-GEN-16, ADR-0021): started by the agent's host (Claude Code reads the
// repository's .mcp.json), with the user's own rights; it opens no network port. stdout is the MCP channel only.
import { homedir } from "node:os";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createQajitsuMcpServer } from "./server.js";

const server = createQajitsuMcpServer({ env: process.env, userHome: homedir() });
await server.connect(new StdioServerTransport());
