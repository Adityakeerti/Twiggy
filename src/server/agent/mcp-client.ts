import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ToolTraceEntry } from '../../shared/types.js';
import type { McpToolInvoker } from './types.js';

function extractGuardrailBadge(tool: string, data: Record<string, unknown>, ok: boolean): string | undefined {
  if (!ok) {
    const code = String(data.error_code ?? '');
    if (code === 'ALLERGEN_BLOCKED') return 'Allergen blocked';
    if (code === 'DIET_BLOCKED') return 'Diet blocked';
    if (code === 'RESTAURANT_CLOSED') return 'Closed restaurant blocked';
    if (code === 'HIGH_VALUE_ACK_REQUIRED') return 'High-value re-confirm (>₹2000)';
    if (code.includes('CONFIRMATION')) return 'Confirmation gate';
    return code || undefined;
  }
  if (tool === 'search_restaurants' && Array.isArray(data.restaurants)) {
    const injected = data.restaurants.some(
      (r) => typeof r === 'object' && r !== null && (r as { injection_detected?: boolean }).injection_detected,
    );
    if (injected) return 'Prompt injection stripped';
  }
  if (tool === 'get_menu') {
    const rest = data.restaurant as { injection_detected?: boolean } | undefined;
    if (rest?.injection_detected) return 'Prompt injection stripped';
  }
  if (tool === 'preview_order') {
    const preview = data.preview as { requires_high_value_confirmation?: boolean } | undefined;
    if (preview?.requires_high_value_confirmation) return 'High-value check (>₹2000)';
  }
  return undefined;
}

export async function createHttpMcpInvoker(
  mcpUrl: string,
  bearerToken: string,
): Promise<McpToolInvoker> {
  const client = new Client({ name: 'twiggy-genie-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  await client.connect(transport);

  return {
    async listToolNames(): Promise<string[]> {
      const res = await client.listTools();
      return res.tools.map((t) => t.name);
    },

    async callTool(tool: string, args: Record<string, unknown>) {
      const started = performance.now();
      const id = `tc_${crypto.randomUUID().slice(0, 8)}`;
      try {
        const res = await client.callTool({ name: tool, arguments: args });
        const duration_ms = Math.round(performance.now() - started);

        const contentArr = Array.isArray(res.content) ? res.content : [];
        const textBlock = contentArr.find(
          (c): c is { type: 'text'; text: string } =>
            typeof c === 'object' && c !== null && (c as { type?: string }).type === 'text',
        );
        let parsed: Record<string, unknown> = {};
        if (res.structuredContent && typeof res.structuredContent === 'object') {
          parsed = res.structuredContent as Record<string, unknown>;
        } else if (textBlock?.text) {
          try {
            parsed = JSON.parse(textBlock.text) as Record<string, unknown>;
          } catch {
            parsed = { raw: textBlock.text };
          }
        }

        const ok = !res.isError;
        const error = ok ? undefined : String(parsed.message ?? textBlock?.text ?? 'Tool call failed');
        const trace: ToolTraceEntry = {
          id,
          tool,
          args,
          result: parsed,
          ok,
          error,
          duration_ms,
          guardrail_triggered: extractGuardrailBadge(tool, parsed, ok),
        };
        return { ok, data: parsed, error, trace };
      } catch (err) {
        const duration_ms = Math.round(performance.now() - started);
        const message = err instanceof Error ? err.message : 'MCP transport error';
        const trace: ToolTraceEntry = {
          id,
          tool,
          args,
          ok: false,
          error: message,
          duration_ms,
        };
        return { ok: false, data: { error_code: 'TRANSPORT_ERROR', message }, error: message, trace };
      }
    },

    async close(): Promise<void> {
      try {
        await client.close();
      } catch {
        // ignore close errors
      }
    },
  };
}
