import { useState } from 'react';
import { Check, Copy, ShieldCheck } from 'lucide-react';
import { ALLERGENS, CITIES, type Diet, type UserProfile } from '../../shared/types';
import { api, setStoredToken } from '../api';
import { VegMark } from './VegMark';

interface AuthScreenProps {
  onAuthenticated: (user: UserProfile) => void;
}

const TEST_PROFILES: Array<{
  label: string;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: number;
}> = [
  { label: 'Jain, no gluten', city: 'Mumbai', diet: 'jain', allergens: ['gluten'], budget: 600 },
  { label: 'Non-veg, no shellfish', city: 'Chennai', diet: 'nonveg', allergens: ['shellfish'], budget: 700 },
  { label: 'Veg, ₹400 cap', city: 'Pune', diet: 'veg', allergens: [], budget: 400 },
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
  const [copiedField, setCopiedField] = useState<'email' | 'pass' | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const copyText = (val: string, field: 'email' | 'pass') => {
    void navigator.clipboard?.writeText(val);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1600);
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
      setError(err instanceof Error ? err.message : 'Could not sign in');
    } finally {
      setLoading(false);
    }
  };

  const signInDemo = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await api.demoLogin();
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in to demo account');
    } finally {
      setLoading(false);
    }
  };

  const launchProfile = async (p: (typeof TEST_PROFILES)[number]) => {
    setError('');
    setLoading(true);
    try {
      const res = await api.evalToken({
        diet: p.diet,
        allergens: p.allergens,
        city: p.city,
        budget: p.budget,
        name: p.label,
      });
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start test session');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F5F7] flex flex-col">
      <header className="px-6 md:px-10 h-16 flex items-center justify-between border-b border-[#E5E7EB] bg-white">
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-lg bg-[#D9381E] text-white font-display font-bold text-sm flex items-center justify-center">
            t
          </span>
          <span className="font-display font-bold text-[17px] text-[#141519]">twiggy</span>
        </div>
        <span className="text-[13px] text-[#646772] hidden sm:inline">
          120 restaurants across Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center p-5 md:p-10">
        <div className="w-full max-w-[980px] grid lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left editorial column */}
          <div className="lg:col-span-6 space-y-7">
            <div>
              <h1 className="font-display text-[36px] md:text-[44px] font-semibold leading-[1.08] text-[#141519] mb-4">
                Order food by talking, without guessing what is safe.
              </h1>
              <p className="text-[15px] leading-relaxed text-[#646772] max-w-[46ch]">
                Tell Genie what you want in English or Hinglish. Your diet, allergens, budget, and delivery confirmations are enforced by the server before any order is placed.
              </p>
            </div>

            {/* Quiet receipt preview mockup — grounded in the food ordering domain */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5 max-w-[400px]">
              <div className="flex items-center justify-between mb-3">
                <span className="text-[13px] font-semibold text-[#141519]">Chaat Hub 1</span>
                <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#15803D]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Verified safe
                </span>
              </div>
              <div className="flex items-center justify-between text-[13px] py-2 border-t border-[#F4F5F7]">
                <span className="flex items-center gap-2 text-[#141519]">
                  <VegMark type="veg" size={12} />
                  Idli Sambar
                </span>
                <span className="tabular font-medium">₹286</span>
              </div>
              <div className="flex items-center justify-between text-[12px] text-[#646772] py-1">
                <span>Delivery and GST</span>
                <span className="tabular">₹49</span>
              </div>
              <div className="receipt-divider mt-2 pt-2.5 flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#141519]">Total, 22 min ETA</span>
                <span className="text-[14px] font-bold tabular text-[#141519]">₹335</span>
              </div>
            </div>

            {/* Secondary quick-switch test profiles */}
            <div>
              <div className="text-[12px] text-[#646772] mb-2">Or open a fresh sandbox profile</div>
              <div className="flex flex-wrap gap-2">
                {TEST_PROFILES.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    disabled={loading}
                    onClick={() => void launchProfile(p)}
                    className="text-[12px] font-medium text-[#141519] bg-white hover:bg-[#FAFAFB] border border-[#E5E7EB] hover:border-[#C7CAD1] px-3 py-1.5 rounded-full transition cursor-pointer disabled:opacity-50"
                  >
                    {p.label} ({p.city})
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right sign-in card */}
          <div className="lg:col-span-6">
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 md:p-7 max-w-[440px] lg:ml-auto">
              {/* Featured 1-click Demo Account box */}
              <div className="rounded-xl bg-[#FAFAFB] border border-[#E5E7EB] p-4 mb-6">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div>
                    <div className="text-[13px] font-semibold text-[#141519]">Demo account</div>
                    <div className="text-[12px] text-[#646772]">Bengaluru, vegetarian, peanut-free</div>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void signInDemo()}
                    className="px-3.5 py-2 rounded-lg bg-[#D9381E] hover:bg-[#BF2E17] text-white text-[13px] font-semibold transition cursor-pointer disabled:opacity-60 shrink-0"
                  >
                    Try demo
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-[#E5E7EB] text-[12px]">
                  <button
                    type="button"
                    onClick={() => copyText('demo@twiggy.app', 'email')}
                    className="flex items-center justify-between gap-1 bg-white border border-[#E5E7EB] rounded-lg px-2.5 py-1.5 text-[#141519] hover:border-[#C7CAD1] cursor-pointer"
                  >
                    <span className="truncate">demo@twiggy.app</span>
                    {copiedField === 'email' ? <Check className="w-3 h-3 text-[#15803D] shrink-0" /> : <Copy className="w-3 h-3 text-[#9CA0AA] shrink-0" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => copyText('twiggy1234', 'pass')}
                    className="flex items-center justify-between gap-1 bg-white border border-[#E5E7EB] rounded-lg px-2.5 py-1.5 text-[#141519] hover:border-[#C7CAD1] cursor-pointer"
                  >
                    <span className="truncate">twiggy1234</span>
                    {copiedField === 'pass' ? <Check className="w-3 h-3 text-[#15803D] shrink-0" /> : <Copy className="w-3 h-3 text-[#9CA0AA] shrink-0" />}
                  </button>
                </div>
              </div>

              <div className="flex border-b border-[#E5E7EB] mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                  }}
                  className={`flex-1 pb-2.5 text-[13px] font-semibold border-b-2 transition cursor-pointer ${
                    mode === 'login'
                      ? 'border-[#141519] text-[#141519]'
                      : 'border-transparent text-[#646772] hover:text-[#141519]'
                  }`}
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signup');
                    setError('');
                  }}
                  className={`flex-1 pb-2.5 text-[13px] font-semibold border-b-2 transition cursor-pointer ${
                    mode === 'signup'
                      ? 'border-[#141519] text-[#141519]'
                      : 'border-transparent text-[#646772] hover:text-[#141519]'
                  }`}
                >
                  Create account
                </button>
              </div>

              {error && (
                <div className="mb-4 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#991B1B] text-[13px] px-3.5 py-2.5">
                  {error}
                </div>
              )}

              <form onSubmit={submit} className="space-y-3.5">
                {mode === 'signup' && (
                  <div>
                    <label className="block text-[12px] font-medium text-[#141519] mb-1">Full name</label>
                    <input
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Rohan Kulkarni"
                      className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px] text-[#141519] placeholder:text-[#9CA0AA] focus:border-[#141519]"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-[12px] font-medium text-[#141519] mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px] text-[#141519] placeholder:text-[#9CA0AA] focus:border-[#141519]"
                  />
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-[#141519] mb-1">Password</label>
                  <input
                    type="password"
                    required
                    minLength={mode === 'signup' ? 6 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter password'}
                    className="w-full rounded-lg border border-[#D4D6DC] px-3 py-2 text-[14px] text-[#141519] placeholder:text-[#9CA0AA] focus:border-[#141519]"
                  />
                </div>

                {mode === 'signup' && (
                  <>
                    <div className="grid grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[12px] font-medium text-[#141519] mb-1">City</label>
                        <select
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          className="w-full rounded-lg border border-[#D4D6DC] px-2.5 py-2 text-[13px] bg-white text-[#141519]"
                        >
                          {CITIES.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[12px] font-medium text-[#141519] mb-1">Diet</label>
                        <select
                          value={diet}
                          onChange={(e) => setDiet(e.target.value as Diet)}
                          className="w-full rounded-lg border border-[#D4D6DC] px-2.5 py-2 text-[13px] bg-white text-[#141519]"
                        >
                          <option value="veg">Veg</option>
                          <option value="jain">Jain</option>
                          <option value="eggetarian">Eggetarian</option>
                          <option value="nonveg">Non-veg</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[12px] font-medium text-[#141519] mb-1">Budget</label>
                        <input
                          type="number"
                          min={100}
                          value={budget}
                          onChange={(e) => setBudget(Number(e.target.value) || 500)}
                          className="w-full rounded-lg border border-[#D4D6DC] px-2.5 py-2 text-[13px] tabular text-[#141519]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[12px] font-medium text-[#141519] mb-1.5">Allergens to block</label>
                      <div className="flex flex-wrap gap-1.5">
                        {ALLERGENS.map((a) => {
                          const active = allergens.includes(a);
                          return (
                            <button
                              key={a}
                              type="button"
                              onClick={() => toggleAllergen(a)}
                              className={`px-2.5 py-1 rounded-full text-[12px] border transition cursor-pointer ${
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
                  </>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 rounded-lg bg-[#141519] hover:bg-[#2A2C34] text-white text-[14px] font-semibold transition cursor-pointer disabled:opacity-60 mt-1"
                >
                  {loading ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create account'}
                </button>
              </form>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
