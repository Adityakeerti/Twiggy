import { useState } from 'react';
import { X } from 'lucide-react';
import { ALLERGENS, CITIES, type Diet, type UserProfile } from '../../shared/types';
import { api } from '../api';

export function ProfileModal({
  user,
  onClose,
  onSaved,
}: {
  user: UserProfile;
  onClose: () => void;
  onSaved: (u: UserProfile) => void;
}) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.budget);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const toggle = (a: string) =>
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await api.updateProfile({ name, city, address, diet, allergens, budget });
      onSaved(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save changes');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#141519]/40 flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-md rounded-2xl border border-[#E5E7EB] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E7EB]">
          <div>
            <h3 className="font-display font-semibold text-[16px] text-[#141519]">Profile and safety preferences</h3>
            <p className="text-[12px] text-[#646772]">Applied on every search and cart addition</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-[#646772] hover:bg-[#F4F5F7] hover:text-[#141519] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={save} className="p-6 space-y-4">
          {error && <div className="text-[13px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">{error}</div>}
          <div>
            <label className="block text-[12px] font-medium text-[#141519] mb-1">Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px]" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-[#141519] mb-1">City</label>
              <select value={city} onChange={(e) => setCity(e.target.value)} className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px] bg-white">
                {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[12px] font-medium text-[#141519] mb-1">Diet</label>
              <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)} className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px] bg-white">
                <option value="veg">Vegetarian</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-vegetarian</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[#141519] mb-1">Delivery address</label>
            <input value={address} onChange={(e) => setAddress(e.target.value)} className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px]" />
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[#141519] mb-1">Default budget (₹)</label>
            <input type="number" min={100} value={budget} onChange={(e) => setBudget(Number(e.target.value) || 500)} className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px] tabular" />
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[#141519] mb-1.5">Blocked allergens</label>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGENS.map((a) => {
                const active = allergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggle(a)}
                    className={`px-3 py-1 rounded-full text-[12px] border transition cursor-pointer ${
                      active
                        ? 'bg-[#141519] border-[#141519] text-white font-medium'
                        : 'bg-white border-[#D4D6DC] text-[#646772] hover:border-[#9CA0AA]'
                    }`}
                  >
                    {a.replace('_', ' ')}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex gap-2.5 pt-2">
            <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-lg border border-[#E5E7EB] text-[13px] font-semibold text-[#141519] hover:bg-[#F4F5F7] cursor-pointer">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-lg bg-[#D9381E] hover:bg-[#BF2E17] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-60">
              {saving ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
