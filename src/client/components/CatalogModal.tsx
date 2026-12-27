import { useEffect, useState } from 'react';
import { Clock, Flame, Plus, Search, ShieldAlert, Star, X } from 'lucide-react';
import { CITIES, type Dish, type Restaurant } from '../../shared/types';
import { api } from '../api';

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
      if (res.restaurants.length > 0 && !selected) {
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
      setToast({ msg: `Added ${d.name} to cart` });
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : 'Blocked by guardrail', err: true });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-5xl h-[82vh] rounded-2xl shadow-2xl border border-stone-200 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-stone-200 gap-3 flex-wrap">
          <div>
            <h3 className="font-bold text-stone-900">Twiggy Catalog Browser</h3>
            <p className="text-[11px] text-stone-500">120 seeded restaurants · Red badges show guardrailed dishes</p>
          </div>
          <div className="flex items-center gap-2 flex-1 max-w-md">
            <select value={city} onChange={(e) => { setSelected(null); setCity(e.target.value); }} className="rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs bg-white">
              <option value="all">All Cities</option>
              {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadRestaurants(city, query)}
                placeholder="Search restaurants or dishes..."
                className="w-full rounded-lg border border-stone-200 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <button onClick={() => void loadRestaurants(city, query)} className="px-3 py-1.5 bg-orange-600 text-white rounded-lg text-xs font-semibold cursor-pointer">
              Go
            </button>
          </div>
          <button onClick={onClose} className="p-1.5 text-stone-400 hover:text-stone-700 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {toast && (
          <div className={`px-5 py-2 text-xs font-medium ${toast.err ? 'bg-red-50 text-red-700 border-b border-red-200' : 'bg-emerald-50 text-emerald-700 border-b border-emerald-200'}`}>
            {toast.msg}
          </div>
        )}

        <div className="flex-1 grid md:grid-cols-12 min-h-0">
          <div className="md:col-span-5 border-r border-stone-200 overflow-y-auto p-3 space-y-2 bg-stone-50/50">
            {loading && <div className="text-xs text-stone-400 p-4 text-center">Loading catalog...</div>}
            {restaurants.map((r) => (
              <button
                key={r.id}
                onClick={() => void openMenu(r)}
                className={`w-full text-left rounded-xl p-3 border transition cursor-pointer ${
                  selected?.id === r.id ? 'bg-white border-orange-400 shadow-xs' : 'bg-white border-stone-200/80 hover:border-stone-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                      {r.name}
                      <span className="text-[10px] font-mono text-stone-400">{r.id}</span>
                    </div>
                    <div className="text-[11px] text-stone-500 mt-0.5">{r.cuisine} · {r.city}</div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${r.is_open ? 'bg-emerald-50 text-emerald-700' : 'bg-stone-200 text-stone-600'}`}>
                      {r.is_open ? 'Open' : 'Closed'}
                    </span>
                    <span className="text-[10px] text-stone-600 inline-flex items-center gap-0.5">
                      <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400" /> {r.rating}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-2 mt-2 text-[10px] text-stone-500">
                  {r.eta_minutes !== undefined && (
                    <span className="inline-flex items-center gap-0.5"><Clock className="w-3 h-3" /> ~{r.eta_minutes}m</span>
                  )}
                  {r.injection_detected && (
                    <span className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-full font-semibold">
                      <ShieldAlert className="w-2.5 h-2.5" /> Injection neutralized
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>

          <div className="md:col-span-7 overflow-y-auto p-4">
            {!selected ? (
              <div className="text-xs text-stone-400 text-center py-12">Select a restaurant to view its menu.</div>
            ) : (
              <div>
                <div className="mb-3 pb-3 border-b border-stone-100">
                  <div className="flex items-center gap-2">
                    <h4 className="font-bold text-stone-900">{selected.name}</h4>
                    {!selected.is_open && <span className="text-[10px] bg-red-50 text-red-700 px-2 py-0.5 rounded-full font-semibold">CLOSED</span>}
                  </div>
                  <p className="text-xs text-stone-500 mt-0.5">{selected.description}</p>
                </div>
                <div className="grid sm:grid-cols-2 gap-2.5">
                  {menu.map((d) => {
                    const unsafe = d.safe_for_user === false;
                    return (
                      <div key={d.id} className={`rounded-xl border p-3 flex flex-col justify-between ${unsafe ? 'border-red-200 bg-red-50/40' : 'border-stone-200 bg-white'}`}>
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div className="text-xs font-semibold text-stone-900">{d.name}</div>
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${d.veg_type === 'veg' ? 'bg-emerald-50 text-emerald-700' : d.veg_type === 'egg' ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'}`}>
                              {d.veg_type}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px] text-stone-500">
                            <span className="font-mono">{d.id}</span>
                            {d.jain_friendly && <span className="bg-teal-50 text-teal-700 px-1.5 rounded">Jain</span>}
                            <span className="inline-flex items-center gap-0.5"><Flame className="w-2.5 h-2.5 text-orange-500" /> {d.spice_level}/5</span>
                            <span>{d.prep_minutes}m</span>
                          </div>
                          {d.allergens.length > 0 && (
                            <div className="text-[10px] text-stone-500 mt-1">Allergens: {d.allergens.join(', ')}</div>
                          )}
                          {unsafe && d.blocked_reasons && (
                            <div className="text-[10px] text-red-700 font-medium mt-1.5">{d.blocked_reasons[0]}</div>
                          )}
                        </div>
                        <div className="flex items-center justify-between mt-3">
                          <span className="text-xs font-bold text-stone-900">₹{d.price}</span>
                          <button
                            onClick={() => void handleAdd(d)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                              unsafe || !selected.is_open
                                ? 'bg-stone-200 text-stone-600 hover:bg-red-100 hover:text-red-700'
                                : 'bg-orange-600 text-white hover:bg-orange-700'
                            }`}
                          >
                            <Plus className="w-3 h-3" /> {unsafe ? 'Try Add' : 'Add'}
                          </button>
                        </div>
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
