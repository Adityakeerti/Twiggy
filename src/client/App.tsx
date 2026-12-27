import { useEffect, useRef, useState } from 'react';
import {
  Bike,
  CheckCircle2,
  ChefHat,
  Clock,
  Flame,
  LogOut,
  Mic,
  MicOff,
  Minus,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Trash2,
  User,
  Users,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type {
  CartView,
  ChatMessage,
  Dish,
  Order,
  OrderPreview,
  OrderStatus,
  ToolTraceEntry,
  UserProfile,
} from '../shared/types';
import { api, getStoredToken, setStoredToken, streamChat } from './api';
import { AuthScreen } from './components/AuthScreen';
import { CatalogModal } from './components/CatalogModal';
import { GroupOrderModal } from './components/GroupOrderModal';
import { ProfileModal } from './components/ProfileModal';
import { ToolTrace } from './components/ToolTrace';

const STATUS_STEPS: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

function renderInlineMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx} className="font-semibold text-stone-900">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={idx} className="font-mono text-[11px] bg-stone-100 px-1 py-0.5 rounded">{part.slice(1, -1)}</code>;
    }
    return <span key={idx}>{part}</span>;
  });
}

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [provider, setProvider] = useState('local-planner');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [liveTokens, setLiveTokens] = useState('');
  const [liveTools, setLiveTools] = useState<ToolTraceEntry[]>([]);

  const [cart, setCart] = useState<CartView | null>(null);
  const [pendingPreview, setPendingPreview] = useState<OrderPreview | null>(null);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [pastOrders, setPastOrders] = useState<Order[]>([]);
  const [usualDishes, setUsualDishes] = useState<Array<{ dish_id: string; name: string; restaurant_name: string; count: number; unit_price: number }>>([]);
  const [suggestionGreeting, setSuggestionGreeting] = useState('');

  const [showProfile, setShowProfile] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [voiceOut, setVoiceOut] = useState(false);
  const [listening, setListening] = useState(false);
  const [bannerError, setBannerError] = useState('');

  const chatEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const loadWorkspace = async () => {
    const [cartRes, ordersRes, histRes, prefsRes, sugRes, healthRes] = await Promise.all([
      api.cart(),
      api.orders(),
      api.history(),
      api.preferences(),
      api.suggestions(),
      api.health(),
    ]);
    setCart(cartRes.cart);
    setPastOrders(ordersRes.orders);
    const live = ordersRes.orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ?? ordersRes.orders[0] ?? null;
    setActiveOrder(live);
    setMessages(histRes.messages);
    setUsualDishes(prefsRes.usual_dishes);
    setSuggestionGreeting(sugRes.greeting);
    setProvider(healthRes.agent_provider);
  };

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then((res) => {
        setUser(res.user);
        return loadWorkspace();
      })
      .catch(() => {
        setStoredToken(null);
        setUser(null);
      })
      .finally(() => setBooting(false));
  }, []);

  // G3: Live SSE order tracking subscription
  useEffect(() => {
    const token = getStoredToken();
    if (!user || !token || !activeOrder || activeOrder.status === 'DELIVERED' || activeOrder.status === 'CANCELLED') {
      return;
    }
    const es = new EventSource(`/api/orders/${encodeURIComponent(activeOrder.id)}/events?token=${encodeURIComponent(token)}`);
    const handleOrder = (evt: MessageEvent) => {
      try {
        const updated = JSON.parse(evt.data) as Order;
        setActiveOrder(updated);
        setPastOrders((prev) => [updated, ...prev.filter((o) => o.id !== updated.id)]);
      } catch {
        // ignore malformed event
      }
    };
    es.addEventListener('order', handleOrder as EventListener);
    return () => {
      es.removeEventListener('order', handleOrder as EventListener);
      es.close();
    };
  }, [user, activeOrder?.id, activeOrder?.status]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveTokens, liveTools]);

  const speak = (text: string) => {
    if (!voiceOut || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const clean = text.replace(/[*`>]/g, '');
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'en-IN';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
  };

  const toggleVoiceInput = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void; stop: () => void };
      webkitSpeechRecognition?: new () => { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void; stop: () => void };
    };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      setBannerError('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript;
      if (transcript) {
        setInput(transcript);
        void sendMessage(transcript);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setBannerError('');
    setInput('');
    setSending(true);
    setLiveTokens('');
    setLiveTools([]);

    const tempUserMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    await streamChat(text, {
      onToolResult: (trace) => {
        setLiveTools((prev) => [...prev, trace]);
      },
      onToken: (chunk) => {
        setLiveTokens((prev) => prev + chunk);
      },
      onCart: (c) => setCart(c),
      onPreview: (p) => setPendingPreview(p),
      onOrder: (o) => {
        setActiveOrder(o);
        setPastOrders((prev) => [o, ...prev.filter((x) => x.id !== o.id)]);
      },
      onDone: (payload) => {
        setMessages((prev) => [...prev, payload.message]);
        setCart(payload.cart);
        setPendingPreview(payload.pending_preview);
        if (payload.active_order) setActiveOrder(payload.active_order);
        setLiveTokens('');
        setLiveTools([]);
        speak(payload.message.content);
        void api.preferences().then((p) => setUsualDishes(p.usual_dishes)).catch(() => {});
      },
      onError: (err) => {
        setBannerError(err);
        setLiveTokens('');
        setLiveTools([]);
      },
    });
    setSending(false);
  };

  const handleManualAdd = async (dishId: string) => {
    const res = await api.addToCart(dishId, 1);
    setCart(res.cart);
    setPendingPreview(null);
  };

  const handleQtyChange = async (dishId: string, nextQty: number) => {
    setBannerError('');
    try {
      const res = await api.updateCartQty(dishId, nextQty);
      setCart(res.cart);
      setPendingPreview(null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to update cart');
    }
  };

  const handlePreviewFromCart = async () => {
    setBannerError('');
    try {
      const res = await api.previewOrder();
      setPendingPreview(res.preview);
      setMessages((prev) => [
        ...prev,
        {
          id: `pv_${Date.now()}`,
          role: 'assistant',
          content: res.preview.message,
          timestamp: new Date().toISOString(),
          preview: res.preview,
          quick_replies: ['Yes, confirm order', 'No, cancel'],
        },
      ]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Preview failed');
    }
  };

  const handleConfirmPreview = async (preview: OrderPreview) => {
    setBannerError('');
    try {
      const res = await api.placeOrder(preview.confirmation_id, preview.requires_high_value_confirmation);
      setActiveOrder(res.order);
      setPastOrders((prev) => [res.order, ...prev.filter((o) => o.id !== res.order.id)]);
      setPendingPreview(null);
      const cartRes = await api.cart();
      setCart(cartRes.cart);
      void api.preferences().then((p) => setUsualDishes(p.usual_dishes)).catch(() => {});
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Could not place order');
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      const res = await api.cancelOrder(orderId);
      setActiveOrder(res.order);
      setPastOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Could not cancel order');
    }
  };

  const handleAdvanceOrder = async (orderId: string) => {
    try {
      const res = await api.advanceOrder(orderId);
      setActiveOrder(res.order);
      setPastOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Could not advance order');
    }
  };

  const handleResetChat = async () => {
    await api.clearHistory();
    setMessages([]);
    setPendingPreview(null);
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setStoredToken(null);
    setUser(null);
    setMessages([]);
    setCart(null);
    setActiveOrder(null);
  };

  if (booting) {
    return <div className="min-h-screen flex items-center justify-center bg-[#faf8f5] text-stone-500 text-sm">Loading Twiggy Genie...</div>;
  }

  if (!user) {
    return (
      <AuthScreen
        onAuthenticated={(u) => {
          setUser(u);
          void loadWorkspace();
        }}
      />
    );
  }

  const starterPrompts = [
    'order something spicy under 300 that arrives in 30 minutes, no peanuts',
    'kuch spicy aur sasta veg dinner dikhao',
    'get me a light jain lunch',
    'order 10 paneer biryanis for the office',
    'I want prawn curry',
    'something nice',
  ];

  const activeStepIdx = activeOrder ? STATUS_STEPS.indexOf(activeOrder.status) : -1;

  return (
    <div className="h-screen flex flex-col bg-[#faf8f5] overflow-hidden">
      {/* Top Navbar */}
      <header className="h-14 bg-white border-b border-stone-200/90 px-4 md:px-6 flex items-center justify-between shrink-0 gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-orange-500 to-orange-600 text-white flex items-center justify-center shadow-xs shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="leading-tight truncate">
            <div className="font-display font-extrabold text-sm text-stone-900">Twiggy · Genie</div>
            <div className="text-[10px] text-stone-500 flex items-center gap-1.5">
              <span>{user.city}</span>
              <span>·</span>
              <span className="capitalize font-semibold text-emerald-700">{user.diet}</span>
              {user.allergens.length > 0 && (
                <>
                  <span>·</span>
                  <span className="text-red-600 font-semibold">No {user.allergens.join(', ')}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button onClick={() => setShowCatalog(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 hover:bg-stone-50 text-xs font-medium text-stone-700 cursor-pointer">
            <Store className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Menu</span>
          </button>
          <button onClick={() => setShowGroup(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 hover:bg-stone-50 text-xs font-medium text-stone-700 cursor-pointer">
            <Users className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Group</span>
          </button>
          <button onClick={() => setShowProfile(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-200 hover:bg-stone-50 text-xs font-medium text-stone-700 cursor-pointer">
            <User className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{user.name.split(' ')[0]}</span>
          </button>
          <button onClick={handleResetChat} title="New chat" className="p-1.5 rounded-lg border border-stone-200 hover:bg-stone-50 text-stone-600 cursor-pointer">
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => void handleLogout()} title="Sign out" className="p-1.5 rounded-lg border border-stone-200 hover:bg-red-50 hover:text-red-600 text-stone-600 cursor-pointer">
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {bannerError && (
        <div className="bg-red-50 border-b border-red-200 text-red-700 text-xs px-4 py-2 flex items-center justify-between shrink-0">
          <span>{bannerError}</span>
          <button onClick={() => setBannerError('')} className="font-semibold underline cursor-pointer">Dismiss</button>
        </div>
      )}

      {/* Main Split Workspace */}
      <main className="flex-1 grid lg:grid-cols-12 min-h-0">
        {/* Left: Genie Streaming Chat */}
        <section className="lg:col-span-8 flex flex-col min-h-0 border-r border-stone-200/80">
          <div className="flex-1 overflow-y-auto px-4 md:px-6 py-5 space-y-4">
            {messages.length === 0 && (
              <div className="max-w-2xl mx-auto pt-4">
                <div className="rounded-3xl bg-white border border-stone-200/80 p-6 shadow-xs mb-4">
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-orange-700 bg-orange-50 px-2.5 py-1 rounded-full mb-3">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Guardrails active · MCP `/mcp` · {provider}
                  </div>
                  <h2 className="text-xl font-extrabold text-stone-900 mb-1">
                    Hi {user.name.split(' ')[0]}, what are you craving?
                  </h2>
                  <p className="text-xs text-stone-500 leading-relaxed mb-4">
                    {suggestionGreeting} Try natural English, Hinglish, multi-turn edits (&ldquo;make it two&rdquo;, &ldquo;swap for something less spicy&rdquo;), or test my allergen &amp; ₹2,000 safety gates!
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {starterPrompts.map((p) => (
                      <button
                        key={p}
                        onClick={() => void sendMessage(p)}
                        className="text-left text-xs bg-stone-50 hover:bg-orange-50 hover:border-orange-200 hover:text-orange-800 border border-stone-200 px-3 py-1.5 rounded-full transition cursor-pointer"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[88%] md:max-w-[78%] ${m.role === 'user' ? 'bg-orange-600 text-white rounded-2xl rounded-br-md px-4 py-2.5 text-sm shadow-xs' : 'bg-white border border-stone-200/80 rounded-2xl rounded-bl-md px-4 py-3 text-sm shadow-xs'}`}>
                  <div className="whitespace-pre-wrap leading-relaxed">
                    {m.role === 'user' ? m.content : renderInlineMarkdown(m.content)}
                  </div>

                  {m.tool_calls && m.tool_calls.length > 0 && <ToolTrace calls={m.tool_calls} />}

                  {m.dishes && m.dishes.length > 0 && (
                    <div className="mt-3 grid sm:grid-cols-2 gap-2">
                      {m.dishes.map((d) => (
                        <div key={d.id} className="rounded-xl border border-stone-200 bg-stone-50/70 p-2.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-stone-900 truncate">{d.name}</div>
                            <div className="text-[10px] text-stone-500 flex items-center gap-1.5 mt-0.5">
                              <span>₹{d.price}</span>
                              <span>·</span>
                              <span className="inline-flex items-center gap-0.5"><Flame className="w-2.5 h-2.5 text-orange-500" /> {d.spice_level}/5</span>
                              <span>·</span>
                              <span>{d.veg_type}</span>
                            </div>
                          </div>
                          <button
                            onClick={() => void sendMessage(`order ${d.name}`)}
                            className="px-2 py-1 bg-white border border-stone-200 hover:border-orange-400 hover:text-orange-700 rounded-lg text-[10px] font-semibold shrink-0 cursor-pointer"
                          >
                            Select
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {m.preview && pendingPreview?.confirmation_id === m.preview.confirmation_id && (
                    <div className={`mt-3 rounded-xl border p-3 ${m.preview.requires_high_value_confirmation ? 'bg-amber-50 border-amber-300' : 'bg-orange-50/60 border-orange-200'}`}>
                      <div className="flex items-center justify-between text-xs font-bold text-stone-900 mb-1">
                        <span>{m.preview.restaurant_name}</span>
                        <span>₹{m.preview.total}</span>
                      </div>
                      <div className="text-[11px] text-stone-600 mb-2">
                        ETA ~{m.preview.estimated_eta_minutes} min · Confirmation ID:{' '}
                        <code className="font-mono text-[10px] bg-white px-1 rounded border">{m.preview.confirmation_id}</code>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => void sendMessage('yes')}
                          className="flex-1 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          Yes, confirm order
                        </button>
                        <button
                          onClick={() => void sendMessage('no')}
                          className="px-3 py-1.5 rounded-lg bg-white border border-stone-200 text-stone-600 text-xs font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {m.quick_replies && m.quick_replies.length > 0 && m.role === 'assistant' && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {m.quick_replies.map((qr) => (
                        <button
                          key={qr}
                          onClick={() => void sendMessage(qr)}
                          className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-stone-50 border border-stone-200 hover:border-orange-400 hover:text-orange-700 transition cursor-pointer"
                        >
                          {qr}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {sending && (
              <div className="flex justify-start">
                <div className="max-w-[82%] bg-white border border-stone-200/80 rounded-2xl rounded-bl-md px-4 py-3 text-sm shadow-xs">
                  {liveTokens ? (
                    <div className="whitespace-pre-wrap leading-relaxed">{renderInlineMarkdown(liveTokens)}<span className="inline-block w-1.5 h-3.5 bg-orange-500 animate-pulse ml-0.5 align-middle" /></div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-stone-500">
                      <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
                      Genie is calling Twiggy MCP tools...
                    </div>
                  )}
                  {liveTools.length > 0 && <ToolTrace calls={liveTools} />}
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Chat Composer */}
          <div className="bg-white border-t border-stone-200/90 px-4 md:px-6 py-3 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage();
              }}
              className="flex items-center gap-2"
            >
              <button
                type="button"
                onClick={toggleVoiceInput}
                title={listening ? 'Stop listening' : 'Voice order (Speech-to-Text)'}
                className={`p-2.5 rounded-xl border transition cursor-pointer ${
                  listening
                    ? 'bg-red-500 border-red-500 text-white animate-pulse'
                    : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setVoiceOut((v) => !v)}
                title={voiceOut ? 'Mute Genie voice reply' : 'Enable Genie voice reply'}
                className={`p-2.5 rounded-xl border transition cursor-pointer ${
                  voiceOut
                    ? 'bg-orange-50 border-orange-300 text-orange-700'
                    : 'bg-stone-50 border-stone-200 text-stone-500 hover:bg-stone-100'
                }`}
              >
                {voiceOut ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={sending}
                placeholder='Try "spicy veg under ₹300, no peanuts" or "make it two"...'
                className="flex-1 rounded-xl border border-stone-200 bg-stone-50/70 px-4 py-2.5 text-sm focus:outline-none focus:bg-white focus:ring-2 focus:ring-orange-500/25 focus:border-orange-500"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="p-2.5 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
              >
                <Send className="w-4 h-4" />
                <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          </div>
        </section>

        {/* Right: Live Cart + Live Order Tracker + Usual Picks */}
        <aside className="lg:col-span-4 bg-white overflow-y-auto p-4 md:p-5 space-y-5">
          {/* Live Cart Panel */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-orange-600" />
                <h3 className="font-bold text-sm text-stone-900">Live Cart</h3>
                {cart && cart.item_count > 0 && (
                  <span className="text-[10px] font-bold bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded-full">
                    {cart.item_count}
                  </span>
                )}
              </div>
              {cart && cart.items.length > 0 && (
                <button
                  onClick={() => void api.clearCart().then((r) => { setCart(r.cart); setPendingPreview(null); })}
                  className="text-[11px] text-stone-400 hover:text-red-600 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-stone-200 p-6 text-center">
                <ShoppingBag className="w-6 h-6 text-stone-300 mx-auto mb-2" />
                <div className="text-xs font-medium text-stone-500">Your cart is empty</div>
                <div className="text-[11px] text-stone-400 mt-0.5">Ask Genie or browse the menu to add dishes</div>
              </div>
            ) : (
              <div className="rounded-2xl border border-stone-200 bg-stone-50/60 p-3.5 space-y-3">
                <div className="flex items-center justify-between border-b border-stone-200/80 pb-2">
                  <div>
                    <div className="text-xs font-bold text-stone-900">{cart.restaurant_name}</div>
                    <div className="text-[10px] text-stone-500 inline-flex items-center gap-1">
                      <Clock className="w-2.5 h-2.5" /> ETA ~{cart.estimated_eta_minutes} min ({cart.distance_km} km)
                    </div>
                  </div>
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${cart.restaurant_is_open ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                    {cart.restaurant_is_open ? 'Open' : 'Closed'}
                  </span>
                </div>

                <div className="space-y-2">
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-stone-800 truncate">{item.name}</div>
                        <div className="text-[10px] text-stone-500">₹{item.unit_price} · spice {item.spice_level}/5</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button onClick={() => void handleQtyChange(item.dish_id, item.quantity - 1)} className="w-5 h-5 rounded border border-stone-300 bg-white flex items-center justify-center cursor-pointer">
                          {item.quantity === 1 ? <Trash2 className="w-2.5 h-2.5 text-red-500" /> : <Minus className="w-2.5 h-2.5" />}
                        </button>
                        <span className="w-4 text-center font-semibold text-xs tabular-nums">{item.quantity}</span>
                        <button onClick={() => void handleQtyChange(item.dish_id, item.quantity + 1)} className="w-5 h-5 rounded border border-stone-300 bg-white flex items-center justify-center cursor-pointer">
                          <Plus className="w-2.5 h-2.5" />
                        </button>
                        <span className="w-10 text-right font-semibold tabular-nums">₹{item.line_total}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-t border-stone-200/80 pt-2 space-y-1 text-[11px] text-stone-600">
                  <div className="flex justify-between"><span>Subtotal</span><span>₹{cart.subtotal}</span></div>
                  <div className="flex justify-between"><span>Delivery fee</span><span>{cart.delivery_fee === 0 ? 'FREE' : `₹${cart.delivery_fee}`}</span></div>
                  <div className="flex justify-between"><span>GST (5%)</span><span>₹{cart.tax}</span></div>
                  <div className="flex justify-between font-bold text-stone-900 text-xs pt-1"><span>Total</span><span>₹{cart.total}</span></div>
                </div>

                {cart.exceeds_high_value_threshold && (
                  <div className="rounded-lg bg-amber-50 border border-amber-300 text-amber-800 text-[10px] font-medium px-2.5 py-1.5">
                    Above ₹2,000 — explicit re-confirmation required before ordering.
                  </div>
                )}

                {pendingPreview ? (
                  <button onClick={() => void handleConfirmPreview(pendingPreview)} className="w-full py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer">
                    Confirm & Place Order (₹{pendingPreview.total})
                  </button>
                ) : (
                  <button onClick={() => void handlePreviewFromCart()} className="w-full py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold cursor-pointer">
                    Preview Order & Get Confirmation ID
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Live Order Tracker (G3 SSE) */}
          {activeOrder && (
            <div className="pt-4 border-t border-stone-100">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  {activeOrder.status === 'CANCELLED' ? (
                    <XCircle className="w-4 h-4 text-red-500" />
                  ) : activeOrder.status === 'OUT_FOR_DELIVERY' ? (
                    <Bike className="w-4 h-4 text-orange-600" />
                  ) : activeOrder.status === 'DELIVERED' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <ChefHat className="w-4 h-4 text-orange-600" />
                  )}
                  <h3 className="font-bold text-sm text-stone-900">Live Order Tracker</h3>
                </div>
                <span className="font-mono text-[10px] text-stone-500">{activeOrder.id}</span>
              </div>

              <div className="rounded-2xl border border-stone-200 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold text-stone-900">{activeOrder.restaurant_name}</div>
                    <div className="text-[10px] text-stone-500">₹{activeOrder.total} · ETA ~{activeOrder.estimated_eta_minutes}m</div>
                  </div>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    activeOrder.status === 'DELIVERED' ? 'bg-emerald-100 text-emerald-800'
                      : activeOrder.status === 'CANCELLED' ? 'bg-red-100 text-red-800'
                        : 'bg-orange-100 text-orange-800'
                  }`}>
                    {activeOrder.status.replace(/_/g, ' ')}
                  </span>
                </div>

                {activeOrder.status !== 'CANCELLED' && (
                  <div className="flex items-center gap-1">
                    {STATUS_STEPS.map((st, idx) => (
                      <div key={st} className="flex-1">
                        <div className={`h-1.5 rounded-full transition-all ${idx <= activeStepIdx ? 'bg-orange-500' : 'bg-stone-200'}`} />
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5 max-h-32 overflow-y-auto">
                  {[...activeOrder.events].reverse().map((ev, i) => (
                    <div key={i} className="text-[10px] flex items-start justify-between gap-2 text-stone-600">
                      <span><strong className="text-stone-800">{ev.status.replace(/_/g, ' ')}:</strong> {ev.note}</span>
                      <span className="text-stone-400 shrink-0 tabular-nums">{new Date(ev.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  ))}
                </div>

                {activeOrder.status !== 'DELIVERED' && activeOrder.status !== 'CANCELLED' && (
                  <div className="flex gap-2 pt-1">
                    <button onClick={() => void handleAdvanceOrder(activeOrder.id)} className="flex-1 py-1.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 text-[11px] font-semibold cursor-pointer">
                      Next Step (SSE)
                    </button>
                    <button onClick={() => void handleCancelOrder(activeOrder.id)} className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-[11px] font-semibold cursor-pointer">
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* G2: Preference Memory / Your Usual */}
          {usualDishes.length > 0 && (
            <div className="pt-4 border-t border-stone-100">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-bold text-xs uppercase tracking-wider text-stone-500">Your Usuals</h3>
                <button onClick={() => void sendMessage('order my usual')} className="text-[11px] font-semibold text-orange-600 hover:underline cursor-pointer">
                  Reorder usual
                </button>
              </div>
              <div className="space-y-1.5">
                {usualDishes.slice(0, 3).map((u) => (
                  <button
                    key={u.dish_id}
                    onClick={() => void handleManualAdd(u.dish_id).catch((e) => setBannerError(e.message))}
                    className="w-full text-left flex items-center justify-between rounded-xl border border-stone-200/80 hover:border-orange-300 px-3 py-2 text-xs transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-stone-800 truncate">{u.name}</div>
                      <div className="text-[10px] text-stone-500">{u.restaurant_name} · {u.count}× ordered</div>
                    </div>
                    <span className="text-xs font-bold text-stone-900 shrink-0">₹{u.unit_price}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {pastOrders.length > 1 && (
            <div className="pt-3 border-t border-stone-100">
              <h3 className="font-bold text-xs uppercase tracking-wider text-stone-500 mb-2">Recent Orders</h3>
              <div className="space-y-1.5">
                {pastOrders.slice(0, 4).map((o) => (
                  <button
                    key={o.id}
                    onClick={() => setActiveOrder(o)}
                    className="w-full text-left flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg hover:bg-stone-50 cursor-pointer"
                  >
                    <span className="font-medium text-stone-700 truncate">{o.restaurant_name}</span>
                    <span className="text-stone-400 shrink-0">₹{o.total} · {o.status}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      </main>

      {showProfile && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfile(false)}
          onSaved={(u) => {
            setUser(u);
            void loadWorkspace();
          }}
        />
      )}
      {showCatalog && (
        <CatalogModal
          userCity={user.city}
          onClose={() => setShowCatalog(false)}
          onAddDish={handleManualAdd}
        />
      )}
      {showGroup && (
        <GroupOrderModal
          defaultRestaurantId={cart?.restaurant_id || 'R001'}
          onClose={() => setShowGroup(false)}
        />
      )}
    </div>
  );
}
