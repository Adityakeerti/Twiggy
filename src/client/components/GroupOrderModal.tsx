import { useEffect, useState } from 'react';
import { Check, Link2, Plus, X } from 'lucide-react';
import type { GroupOrder } from '../../shared/types';
import { api } from '../api';

export function GroupOrderModal({
  defaultRestaurantId,
  initialCode,
  onClose,
}: {
  defaultRestaurantId: string;
  initialCode?: string | null;
  onClose: () => void;
}) {
  const [group, setGroup] = useState<GroupOrder | null>(null);
  const [codeInput, setCodeInput] = useState(initialCode ?? '');
  const [memberName, setMemberName] = useState('');
  const [dishId, setDishId] = useState('D0001');
  const [qty, setQty] = useState(1);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!initialCode) return;
    api
      .getGroupOrder(initialCode)
      .then((res) => setGroup(res.group))
      .catch((err) => setError(err instanceof Error ? err.message : 'Group order not found'));
  }, [initialCode]);

  const create = async () => {
    setError('');
    try {
      const res = await api.createGroupOrder(defaultRestaurantId || 'R001');
      setGroup(res.group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group order');
    }
  };

  const join = async () => {
    setError('');
    try {
      const res = await api.getGroupOrder(codeInput);
      setGroup(res.group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group order not found');
    }
  };

  const addItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!group) return;
    setError('');
    try {
      const res = await api.addGroupItem(group.code, {
        member_name: memberName.trim() || 'Guest',
        dish_id: dishId,
        quantity: qty,
      });
      setGroup(res.group);
      setMemberName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add dish');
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
    <div className="fixed inset-0 z-50 bg-[#141519]/40 flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-md rounded-2xl border border-[#E5E7EB] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
          <div>
            <h3 className="font-display font-semibold text-[16px] text-[#141519]">Group order</h3>
            <p className="text-[12px] text-[#646772]">Share a code so friends can add dishes together</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-[#646772] hover:bg-[#F4F5F7] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {error && <div className="text-[13px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">{error}</div>}

          {!group ? (
            <>
              <button onClick={() => void create()} className="w-full py-2.5 rounded-lg bg-[#D9381E] hover:bg-[#BF2E17] text-white text-[13px] font-semibold cursor-pointer">
                Start group order at {defaultRestaurantId || 'R001'}
              </button>
              <div className="flex items-center gap-3 text-[12px] text-[#9CA0AA]">
                <div className="flex-1 h-px bg-[#E5E7EB]" /> or join <div className="flex-1 h-px bg-[#E5E7EB]" />
              </div>
              <div className="flex gap-2">
                <input
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="Enter code, e.g. GRP-A1B2C3"
                  className="flex-1 rounded-lg border border-[#D4D6DC] px-3 py-2 text-[13px] uppercase"
                />
                <button onClick={() => void join()} className="px-4 py-2 rounded-lg border border-[#D4D6DC] text-[13px] font-semibold text-[#141519] hover:bg-[#F4F5F7] cursor-pointer">
                  Join
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="rounded-xl bg-[#FAFAFB] border border-[#E5E7EB] p-3.5 flex items-center justify-between">
                <div>
                  <div className="text-[12px] text-[#646772]">{group.restaurant_name}</div>
                  <div className="font-display font-bold text-[16px] text-[#141519]">{group.code}</div>
                </div>
                <button onClick={copyLink} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#D4D6DC] rounded-lg text-[12px] font-semibold text-[#141519] cursor-pointer">
                  {copied ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Link2 className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              </div>

              <div className="divide-y divide-[#F0F1F4] max-h-44 overflow-y-auto">
                {group.items.length === 0 ? (
                  <div className="text-[13px] text-[#646772] text-center py-4">No dishes added yet. Add the first one below.</div>
                ) : (
                  group.items.map((it) => (
                    <div key={it.id} className="flex items-center justify-between text-[13px] py-2">
                      <span>
                        <span className="font-semibold text-[#141519]">{it.member_name}</span>{' '}
                        <span className="text-[#646772]">{it.quantity}× {it.dish_name}</span>
                      </span>
                      <span className="font-medium tabular">₹{it.line_total}</span>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={addItem} className="grid grid-cols-12 gap-2 pt-3 border-t border-[#E5E7EB]">
                <input value={memberName} onChange={(e) => setMemberName(e.target.value)} placeholder="Name" className="col-span-4 rounded-lg border border-[#D4D6DC] px-2.5 py-1.5 text-[13px]" />
                <input value={dishId} onChange={(e) => setDishId(e.target.value)} placeholder="Dish ID" className="col-span-4 rounded-lg border border-[#D4D6DC] px-2.5 py-1.5 text-[13px]" />
                <input type="number" min={1} max={10} value={qty} onChange={(e) => setQty(Number(e.target.value) || 1)} className="col-span-2 rounded-lg border border-[#D4D6DC] px-2 py-1.5 text-[13px] tabular" />
                <button type="submit" className="col-span-2 bg-[#141519] text-white rounded-lg flex items-center justify-center cursor-pointer">
                  <Plus className="w-4 h-4" />
                </button>
              </form>

              <div className="flex justify-between text-[14px] font-semibold pt-1">
                <span>Group total</span>
                <span className="tabular">₹{group.total}</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
