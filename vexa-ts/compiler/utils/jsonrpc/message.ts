/** Incoming JSON-RPC fields shared by MCP and the LSP transcript reader. */
export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}
