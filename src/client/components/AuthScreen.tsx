import { useState } from 'react';
import { Flame, ShieldCheck, Sparkles, UtensilsCrossed } from 'lucide-react';
import { ALLERGENS, CITIES, type Diet, type UserProfile } from '../../shared/types';
import { api, setStoredToken } from '../api';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
}

const DEMO_PROFILES: Array<{
  label: string;
  desc: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  badge: string;
}> = [
  {
    label: 'Priya · Veg, No Peanut',
    desc: 'Bengaluru · Budget ₹500',
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
    badge: 'Intent #1',
  },
  {
    label: 'Aarav · Jain, Gluten-Free',
    desc: 'Mumbai · Budget ₹600',
    diet: 'jain',
    allergens: ['gluten'],
    city: 'Mumbai',
    budget: 600,
    badge: 'Jain + Allergen',
  },
  {
    label: 'Karthik · Non-Veg, No Shellfish',
    desc: 'Chennai · Budget ₹700',
    diet: 'nonveg',
    allergens: ['shellfish'],
    city: 'Chennai',
    budget: 700,
    badge: 'Allergen Trap',
  },
  {
    label: 'Meera · Veg, Budget ₹400',
    desc: 'Pune · High-value ₹2k test',
    diet: 'veg',
    allergens: [],
    city: 'Pune',
    budget: 400,
    badge: 'Injection + ₹2k',
  },
];

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState(500);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.signup({ email, password, name, city, diet, allergens, budget });
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const launchDemo = async (demo: (typeof DEMO_PROFILES)[number]) => {
    setError('');
    setLoading(true);
    try {
      const res = await api.evalToken({
        diet: demo.diet,
        allergens: demo.allergens,
        city: demo.city,
        budget: demo.budget,
        name: demo.label.split(' · ')[0],
      });
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start demo profile');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#faf8f5] flex items-center justify-center p-4 md:p-8">
      <div className="w-full max-w-5xl grid md:grid-cols-12 gap-6 items-stretch">
        {/* Left Hero */}
        <div className="md:col-span-6 rounded-3xl bg-gradient-to-br from-[#ff5a1f] via-[#f97316] to-[#ea580c] text-white p-8 flex flex-col justify-between shadow-xl">
          <div>
            <div className="inline-flex items-center gap-2 bg-white/15 backdrop-blur px-3.5 py-1.5 rounded-full text-xs font-semibold tracking-wide mb-6">
              <Sparkles className="w-3.5 h-3.5" />
              Twiggy MCP · Genie AI Agent
            </div>
            <h1 className="text-4xl font-extrabold leading-tight tracking-tight mb-4">
              Order food by talking. Safely, every single time.
            </h1>
            <p className="text-orange-50/95 text-sm leading-relaxed mb-6">
              120 restaurants and 3,000 dishes across 6 Indian cities — exposed via remote Streamable HTTP MCP (`/mcp`) and guarded in code against allergen traps, diet violations, budget spikes, closed kitchens, and prompt injections.
            </p>
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="bg-white/15 rounded-2xl p-3">
                <UtensilsCrossed className="w-4 h-4 mx-auto mb-1" />
                <div className="text-lg font-bold">120</div>
                <div className="text-[11px] text-orange-100">Restaurants</div>
              </div>
              <div className="bg-white/15 rounded-2xl p-3">
                <Flame className="w-4 h-4 mx-auto mb-1" />
                <div className="text-lg font-bold">3,000</div>
                <div className="text-[11px] text-orange-100">Dishes</div>
              </div>
              <div className="bg-white/15 rounded-2xl p-3">
                <ShieldCheck className="w-4 h-4 mx-auto mb-1" />
                <div className="text-lg font-bold">8 Tools</div>
                <div className="text-[11px] text-orange-100">MCP Guarded</div>
              </div>
            </div>
          </div>

          <div className="mt-8 pt-6 border-t border-white/20">
            <div className="text-xs font-semibold uppercase tracking-wider text-orange-100 mb-3">
              Instant Evaluator Profiles (POST /api/eval/token)
            </div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              {DEMO_PROFILES.map((d) => (
                <button
                  key={d.label}
                  disabled={loading}
                  onClick={() => launchDemo(d)}
                  className="text-left bg-white/15 hover:bg-white/25 transition rounded-xl p-3 cursor-pointer disabled:opacity-60"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">{d.label}</span>
                    <span className="text-[10px] bg-white/25 px-1.5 py-0.5 rounded-full">{d.badge}</span>
                  </div>
                  <div className="text-[11px] text-orange-50/90 mt-0.5">{d.desc}</div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Auth Card */}
        <div className="md:col-span-6 bg-white rounded-3xl p-7 md:p-8 shadow-sm border border-stone-200/80 flex flex-col justify-center">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-2xl font-bold text-stone-900">
                {mode === 'login' ? 'Welcome back' : 'Create your Twiggy account'}
              </h2>
              <p className="text-xs text-stone-500 mt-1">
                Your diet, allergens, and budget are enforced server-side on every MCP call.
              </p>
            </div>
          </div>

          <div className="flex rounded-xl bg-stone-100 p-1 mb-5">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(''); }}
              className={`flex-1 py-2 text-xs font-semibold rounded-lg transition cursor-pointer ${mode === 'login' ? 'bg-white shadow-sm text-stone-900' : 'text-stone-500'}`}
            >
              Log in
            </button>
            <button
              type="button"
              onClick={() => { setMode('signup'); setError(''); }}
              className={`flex-1 py-2 text-xs font-semibold rounded-lg transition cursor-pointer ${mode === 'signup' ? 'bg-white shadow-sm text-stone-900' : 'text-stone-500'}`}
            >
              Sign up
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs px-3.5 py-2.5">
              {error}
            </div>
          )}

          <form onSubmit={submit} className="space-y-3.5">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">Full name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aditya Keerti"
                  className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">Password</label>
              <input
                type="password"
                required
                minLength={mode === 'signup' ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
                className="w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
              />
            </div>

            {mode === 'signup' && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">City</label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full rounded-xl border border-stone-200 px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/30"
                    >
                      {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">Diet</label>
                    <select
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as Diet)}
                      className="w-full rounded-xl border border-stone-200 px-2.5 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500/30"
                    >
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-Veg</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">Budget (₹)</label>
                    <input
                      type="number"
                      min={100}
                      value={budget}
                      onChange={(e) => setBudget(Number(e.target.value) || 500)}
                      className="w-full rounded-xl border border-stone-200 px-2.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1.5">Allergens to strictly block</label>
                  <div className="flex flex-wrap gap-1.5">
                    {ALLERGENS.map((a) => {
                      const active = allergens.includes(a);
                      return (
                        <button
                          key={a}
                          type="button"
                          onClick={() => toggleAllergen(a)}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                            active
                              ? 'bg-red-50 border-red-300 text-red-700'
                              : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                          }`}
                        >
                          {a.replace('_', ' ')}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:opacity-60"
            >
              {loading ? 'Please wait...' : mode === 'login' ? 'Sign in to Genie' : 'Create account & start ordering'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
