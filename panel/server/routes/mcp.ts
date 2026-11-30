// MCP server endpoint (docs/mcp.md). Authentication (MCP tokens only) happens in middleware/00.security.ts.
export default defineEventHandler(event => handleMcp(event))
