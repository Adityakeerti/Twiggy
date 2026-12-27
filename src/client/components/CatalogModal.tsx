import { useEffect, useState } from 'react';
import { Clock, Flame, Plus, Search, ShieldAlert, Star, X } from 'lucide-react';
import { CITIES, type Dish, type Restaurant } from '../../shared/types';
import { api } from '../api';
import { VegMark } from './VegMark';

export function CatalogModal({
  userCity,
  onClose,
  onAddDish,
}: {
  userCity: string;
  onClose: () => void;
  onAddDish: (dishId: string) => Promise<void>;
}) {
  const [city, setCity] = useState(userCity);
  const [query, setQuery] = useState('');
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [menu, setMenu] = useState<Dish[]>([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);

  const loadRestaurants = async (c = city, q = query) => {
    setLoading(true);
    try {
      const res = await api.restaurants({ city: c, query: q || undefined, limit: 40, sanitize: true });
      setRestaurants(res.restaurants);
      if (res.restaurants.length === 0) {
        setSelected(null);
        setMenu([]);
      } else if (!selected || !res.restaurants.some((r) => r.id === selected.id)) {
        void openMenu(res.restaurants[0]);
      }
    } finally {
      setLoading(false);
    }
  };

  const openMenu = async (r: Restaurant) => {
    setSelected(r);
    const res = await api.menu(r.id, false);
    setMenu(res.dishes);
  };

  useEffect(() => {
    void loadRestaurants(city, '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city]);

  const handleAdd = async (d: Dish) => {
    setToast(null);
    try {
      await onAddDish(d.id);
      setToast({ msg: `Added ${d.name} to your bag` });
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : 'Blocked by safety check', err: true });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#141519]/45 flex items-center justify-center p-3 md:p-6">
      <div className="bg-white w-full max-w-5xl h-[84vh] rounded-2xl border border-[#E5E7EB] shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#E5E7EB] gap-3 flex-wrap">
          <div>
            <h3 className="font-display font-semibold text-[16px] text-[#141519]">Browse restaurants</h3>
            <p className="text-[12px] text-[#646772]">Dishes conflicting with your diet or allergens are flagged</p>
          </div>
          <div className="flex items-center gap-2 flex-1 max-w-md">
            <select
              value={city}
              onChange={(e) => {
                setSelected(null);
                setCity(e.target.value);
              }}
              className="rounded-lg border border-[#D4D6DC] px-2.5 py-1.5 text-[13px] bg-white"
            >
              <option value="all">All cities</option>
              {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#9CA0AA] absolute left-2.5 top-2.5" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadRestaurants(city, query)}
                placeholder="Search restaurant or dish"
                className="w-full rounded-lg border border-[#D4D6DC] pl-8 pr-3 py-1.5 text-[13px]"
              />
            </div>
            <button onClick={() => void loadRestaurants(city, query)} className="px-3.5 py-1.5 bg-[#141519] text-white rounded-lg text-[13px] font-medium cursor-pointer">
              Search
            </button>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-[#646772] hover:bg-[#F4F5F7] hover:text-[#141519] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {toast && (
          <div className={`px-5 py-2 text-[13px] font-medium border-b ${toast.err ? 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]' : 'bg-[#F0FDF4] text-[#166534] border-[#BBF7D0]'}`}>
            {toast.msg}
          </div>
        )}

        <div className="flex-1 grid md:grid-cols-12 min-h-0">
          <div className="md:col-span-4 border-r border-[#E5E7EB] overflow-y-auto divide-y divide-[#F0F1F4]">
            {loading && <div className="text-[13px] text-[#646772] p-6 text-center">Loading restaurants...</div>}
            {!loading && restaurants.length === 0 && (
              <div className="text-[13px] text-[#646772] p-6 text-center">No restaurants match your search. Try clearing the query or switching city.</div>
            )}
            {restaurants.map((r) => (
              <button
                key={r.id}
                onClick={() => void openMenu(r)}
                className={`w-full text-left px-4 py-3.5 transition cursor-pointer ${
                  selected?.id === r.id ? 'bg-[#F4F5F7]' : 'bg-white hover:bg-[#FAFAFB]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[#141519] truncate">{r.name}</div>
                    <div className="text-[12px] text-[#646772] mt-0.5">{r.cuisine}, {r.city}</div>
                  </div>
                  <div className="flex items-center gap-1 text-[12px] font-medium text-[#141519] shrink-0 tabular">
                    <Star className="w-3 h-3 fill-[#15803D] text-[#15803D]" />
                    {r.rating}
                  </div>
                </div>
                <div className="flex items-center gap-3 mt-2 text-[11px] text-[#646772]">
                  {r.eta_minutes !== undefined && (
                    <span className="inline-flex items-center gap-1 tabular">
                      <Clock className="w-3 h-3" /> {r.eta_minutes} min
                    </span>
                  )}
                  <span className={r.is_open ? 'text-[#15803D] font-medium' : 'text-[#991B1B] font-medium'}>
                    {r.is_open ? 'Open' : 'Closed'}
                  </span>
                  {r.injection_detected && (
                    <span className="inline-flex items-center gap-1 text-[#92400E] bg-[#FEF3C7] px-1.5 py-0.5 rounded-full font-medium">
                      <ShieldAlert className="w-2.5 h-2.5" /> Filtered text
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>

          <div className="md:col-span-8 overflow-y-auto p-5">
            {!selected ? (
              <div className="text-[13px] text-[#646772] text-center py-16">Select a restaurant to view its menu.</div>
            ) : (
              <div>
                <div className="mb-4 pb-4 border-b border-[#E5E7EB]">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-display font-semibold text-[20px] text-[#141519]">{selected.name}</h4>
                    <span className={`text-[12px] font-medium ${selected.is_open ? 'text-[#15803D]' : 'text-[#991B1B]'}`}>
                      {selected.is_open ? 'Open now' : 'Currently closed'}
                    </span>
                  </div>
                  <p className="text-[13px] text-[#646772] mt-1">{selected.description}</p>
                </div>
                <div className="divide-y divide-[#F0F1F4]">
                  {menu.map((d) => {
                    const unsafe = d.safe_for_user === false;
                    return (
                      <div key={d.id} className={`py-3.5 flex items-start justify-between gap-4 ${unsafe ? 'opacity-70' : ''}`}>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <VegMark type={d.veg_type} jain={d.jain_friendly} />
                            <span className="text-[14px] font-medium text-[#141519]">{d.name}</span>
                            {d.jain_friendly && (
                              <span className="text-[11px] font-medium text-[#15803D] bg-[#F0FDF4] px-1.5 py-0.5 rounded">Jain</span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-3 mt-1 text-[12px] text-[#646772]">
                            <span className="font-semibold text-[#141519] tabular">₹{d.price}</span>
                            <span className="inline-flex items-center gap-0.5 tabular">
                              <Flame className="w-3 h-3 text-[#D9381E]" /> {d.spice_level}/5
                            </span>
                            <span className="tabular">{d.prep_minutes} min prep</span>
                            {d.allergens.length > 0 && <span>Contains {d.allergens.join(', ')}</span>}
                          </div>
                          {unsafe && d.blocked_reasons && (
                            <div className="text-[12px] text-[#B91C1C] mt-1">{d.blocked_reasons[0]}</div>
                          )}
                        </div>
                        <button
                          onClick={() => void handleAdd(d)}
                          className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[12px] font-semibold border transition shrink-0 cursor-pointer ${
                            unsafe || !selected.is_open
                              ? 'bg-white border-[#E5E7EB] text-[#646772] hover:border-[#FECACA] hover:text-[#991B1B]'
                              : 'bg-white border-[#D4D6DC] text-[#15803D] hover:bg-[#F0FDF4] hover:border-[#86EFAC]'
                          }`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {unsafe ? 'Blocked' : 'Add'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
