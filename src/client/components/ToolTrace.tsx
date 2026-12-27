import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, ShieldAlert, X } from 'lucide-react';
import type { ToolTraceEntry } from '../../shared/types';

export function ToolTrace({ calls }: { calls: ToolTraceEntry[] }) {
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (!calls || calls.length === 0) return null;
  const badges = [...new Set(calls.map((c) => c.guardrail_triggered).filter(Boolean))] as string[];
  const totalMs = calls.reduce((s, c) => s + (c.duration_ms || 0), 0);

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-1.5 text-[12px] text-[#646772] hover:text-[#141519] py-1 px-2 -ml-2 rounded-md hover:bg-[#F4F5F7] transition cursor-pointer"
        >
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <span>
            {calls.length} tool step{calls.length === 1 ? '' : 's'}
          </span>
          <span className="text-[#9CA0AA] tabular">{totalMs}ms</span>
        </button>
        {badges.map((b) => (
          <span
            key={b}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#92400E] bg-[#FEF3C7] px-2 py-0.5 rounded-full"
          >
            <ShieldAlert className="w-3 h-3" />
            {b}
          </span>
        ))}
      </div>

      {open && (
        <div className="mt-2 border border-[#E5E7EB] rounded-xl bg-[#FAFAFB] divide-y divide-[#E5E7EB] overflow-hidden">
          {calls.map((c) => {
            const isExp = expandedId === c.id;
            return (
              <div key={c.id}>
                <button
                  type="button"
                  onClick={() => setExpandedId(isExp ? null : c.id)}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left text-[12px] hover:bg-[#F4F5F7] transition cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {c.ok ? (
                      <Check className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                    ) : (
                      <X className="w-3.5 h-3.5 text-[#D9381E] shrink-0" />
                    )}
                    <span className="font-medium text-[#141519] shrink-0">{c.tool}</span>
                    <span className="text-[#646772] truncate text-[11px]">{JSON.stringify(c.args)}</span>
                  </div>
                  <span className="text-[11px] text-[#9CA0AA] tabular shrink-0">{c.duration_ms}ms</span>
                </button>
                {isExp && (
                  <div className="border-t border-[#E5E7EB] px-3 py-2.5 bg-[#141519] text-[#E5E7EB] text-[11px] font-mono overflow-x-auto max-h-56">
                    <div className="text-[#9CA0AA] mb-1">Input</div>
                    <pre className="whitespace-pre-wrap break-words">{JSON.stringify(c.args, null, 2)}</pre>
                    <div className="text-[#9CA0AA] mt-2.5 mb-1">{c.ok ? 'Output' : 'Blocked'}</div>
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
