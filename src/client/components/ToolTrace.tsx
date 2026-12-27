import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, ShieldAlert, Wrench, XCircle } from 'lucide-react';
import type { ToolTraceEntry } from '../../shared/types';

export function ToolTrace({ calls }: { calls: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (!calls || calls.length === 0) return null;
  const badges = [...new Set(calls.map((c) => c.guardrail_triggered).filter(Boolean))] as string[];

  return (
    <div className="mt-2.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-stone-600 hover:text-stone-900 bg-stone-100 hover:bg-stone-200/70 px-2.5 py-1 rounded-full transition cursor-pointer"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        <Wrench className="w-3 h-3 text-orange-600" />
        <span>
          {calls.length} MCP tool call{calls.length === 1 ? '' : 's'}
        </span>
        {badges.map((b) => (
          <span
            key={b}
            className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
          >
            <ShieldAlert className="w-2.5 h-2.5" />
            {b}
          </span>
        ))}
      </button>

      {open && (
        <div className="mt-2 space-y-1.5 rounded-xl border border-stone-200 bg-stone-50/90 p-2.5">
          {calls.map((c) => {
            const isExp = expandedId === c.id;
            return (
              <div key={c.id} className="rounded-lg bg-white border border-stone-200/80 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedId(isExp ? null : c.id)}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 text-left text-[11px] hover:bg-stone-50 cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {c.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                    )}
                    <code className="font-mono font-semibold text-stone-800">{c.tool}</code>
                    <span className="text-stone-400 truncate max-w-[180px]">
                      {JSON.stringify(c.args)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {c.guardrail_triggered && (
                      <span className="text-[10px] bg-amber-50 border border-amber-200 text-amber-800 px-1.5 py-0.5 rounded-full">
                        {c.guardrail_triggered}
                      </span>
                    )}
                    <span className="text-[10px] text-stone-400 tabular-nums">{c.duration_ms}ms</span>
                  </div>
                </button>
                {isExp && (
                  <div className="border-t border-stone-100 p-2.5 bg-stone-900 text-stone-100 text-[10px] font-mono overflow-x-auto max-h-56">
                    <div className="text-orange-300 mb-1">args:</div>
                    <pre className="whitespace-pre-wrap break-words">{JSON.stringify(c.args, null, 2)}</pre>
                    <div className="text-emerald-300 mt-2 mb-1">{c.ok ? 'result:' : 'error:'}</div>
                    <pre className="whitespace-pre-wrap break-words">
                      {JSON.stringify(c.ok ? c.result : { error: c.error }, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
