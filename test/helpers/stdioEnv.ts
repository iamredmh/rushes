import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * The environment for a `rushes mcp` child started over stdio. The MCP SDK hands a child only a short list of safe
 * variables (HOME, PATH, USER and the like), so without this the test's own config folder (configDir.ts) is lost and
 * the child, and any desk it starts, reads and writes the real ~/.config/rushes (desks.json, agent defaults).
 */
export function stdioEnv(): Record<string, string> {
  return { ...getDefaultEnvironment(), XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME! };
}
