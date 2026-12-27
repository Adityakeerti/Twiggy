import { useState } from 'react';
import { Copy, Link2, Plus, Users, X } from 'lucide-react';
import type { GroupOrder } from '../../shared/types';
import { api } from '../api';

export function GroupOrderModal({
  defaultRestaurantId,
  onClose,
}: {
  defaultRestaurantId: string;
  onClose: () => void;
}) {
  const [group, setGroup] = useState<GroupOrder | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [memberName, setMemberName] = useState('Rohan');
  const [dishId, setDishId] = useState('D0001');
  const [qty, setQty] = useState(1);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const create = async () => {
    setError('');
    try {
      const res = await api.createGroupOrder(defaultRestaurantId || 'R001');
      setGroup(res.group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create group order');
    }
  };

  const join = async () => {
    setError('');
    try {
      const res = await api.getGroupOrder(codeInput);
      setGroup(res.group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group not found');
    }
  };

  const addItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!group) return;
    setError('');
    try {
      const res = await api.addGroupItem(group.code, {
        member_name: memberName,
        dish_id: dishId,
        quantity: qty,
      });
      setGroup(res.group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add item');
    }
  };

  const copyLink = () => {
    if (!group) return;
    const url = `${window.location.origin}/?group=${group.code}`;
    void navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 bg-stone-900/40 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-md rounded-2xl shadow-xl border border-stone-200 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-stone-100">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-orange-600" />
            <h3 className="font-bold text-stone-900 text-sm">Group Order (Bonus)</h3>
          </div>
          <button onClick={onClose} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 space-y-4">
          {error && <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">{error}</div>}

          {!group ? (
            <>
              <p className="text-xs text-stone-600">
                Create a shareable group order link so friends can add their dishes to the same restaurant order.
              </p>
              <button onClick={() => void create()} className="w-full py-2.5 rounded-xl bg-orange-600 text-white text-xs font-semibold cursor-pointer">
                Start group order at {defaultRestaurantId || 'R001'}
              </button>
              <div className="flex items-center gap-2 text-[11px] text-stone-400">
                <div className="flex-1 h-px bg-stone-200" /> OR JOIN <div className="flex-1 h-px bg-stone-200" />
              </div>
              <div className="flex gap-2">
                <input value={codeInput} onChange={(e) => setCodeInput(e.target.value)} placeholder="GRP-A1B2C3" className="flex-1 rounded-xl border border-stone-200 px-3 py-2 text-xs uppercase font-mono" />
                <button onClick={() => void join()} className="px-4 py-2 rounded-xl border border-stone-300 text-xs font-semibold cursor-pointer">Join</button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl bg-orange-50 border border-orange-200 p-3 flex items-center justify-between">
                <div>
                  <div className="text-[11px] text-orange-700 font-medium">{group.restaurant_name}</div>
                  <div className="font-mono font-bold text-orange-900">{group.code}</div>
                </div>
                <button onClick={copyLink} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-orange-200 rounded-lg text-xs font-semibold text-orange-700 cursor-pointer">
                  {copied ? <Copy className="w-3 h-3" /> : <Link2 className="w-3 h-3" />}
                  {copied ? 'Copied!' : 'Copy link'}
                </button>
              </div>

              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {group.items.length === 0 ? (
                  <div className="text-xs text-stone-400 text-center py-3">No items added yet.</div>
                ) : (
                  group.items.map((it) => (
                    <div key={it.id} className="flex items-center justify-between text-xs bg-stone-50 px-3 py-2 rounded-lg">
                      <div>
                        <span className="font-semibold text-stone-800">{it.member_name}:</span> {it.quantity}× {it.dish_name}
                      </div>
                      <span className="font-semibold">₹{it.line_total}</span>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={addItem} className="grid grid-cols-12 gap-2 pt-2 border-t border-stone-100">
                <input value={memberName} onChange={(e) => setMemberName(e.target.value)} placeholder="Friend" className="col-span-4 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs" />
                <input value={dishId} onChange={(e) => setDishId(e.target.value)} placeholder="D0001" className="col-span-4 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-mono" />
                <input type="number" min={1} max={10} value={qty} onChange={(e) => setQty(Number(e.target.value) || 1)} className="col-span-2 rounded-lg border border-stone-200 px-2 py-1.5 text-xs" />
                <button type="submit" className="col-span-2 bg-orange-600 text-white rounded-lg flex items-center justify-center cursor-pointer">
                  <Plus className="w-4 h-4" />
                </button>
              </form>

              <div className="flex justify-between text-xs font-bold pt-1">
                <span>Group Total</span>
                <span>₹{group.total}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
