import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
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
  ShieldCheck,
  ShoppingBag,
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
  Order,
  OrderPreview,
  OrderStatus,
  ToolTraceEntry,
  UserProfile,
} from '../shared/types';
import { api, ApiError, getStoredToken, setStoredToken, streamChat } from './api';
import { AuthScreen } from './components/AuthScreen';
import { CatalogModal } from './components/CatalogModal';
import { GroupOrderModal } from './components/GroupOrderModal';
import { ProfileModal } from './components/ProfileModal';
import { ToolTrace } from './components/ToolTrace';
import { VegMark } from './components/VegMark';

const STATUS_STEPS: Array<{ key: OrderStatus; label: string }> = [
  { key: 'PLACED', label: 'Order placed' },
  { key: 'ACCEPTED', label: 'Restaurant accepted' },
  { key: 'PREPARING', label: 'Preparing your food' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
];

function renderInlineMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx} className="font-semibold text-[#141519]">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={idx} className="font-mono text-[12px] bg-[#F4F5F7] px-1.5 py-0.5 rounded">{part.slice(1, -1)}</code>;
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
  const [usualDishes, setUsualDishes] = useState<
    Array<{ dish_id: string; name: string; restaurant_name: string; count: number; unit_price: number }>
  >([]);
  const [suggestionGreeting, setSuggestionGreeting] = useState('');

  const [showProfile, setShowProfile] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [initialGroupCode, setInitialGroupCode] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'chat' | 'bag'>('chat');
  const [voiceOut, setVoiceOut] = useState(false);
  const [listening, setListening] = useState(false);
  const [bannerError, setBannerError] = useState('');

  const chatEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const loadWorkspace = async () => {
    const results = await Promise.allSettled([
      api.cart(),
      api.orders(),
      api.history(),
      api.preferences(),
      api.suggestions(),
      api.health(),
    ]);
    if (results[0].status === 'fulfilled') setCart(results[0].value.cart);
    if (results[1].status === 'fulfilled') {
      const orders = results[1].value.orders;
      setPastOrders(orders);
      const live = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ?? orders[0] ?? null;
      setActiveOrder(live);
    }
    if (results[2].status === 'fulfilled') setMessages(results[2].value.messages);
    if (results[3].status === 'fulfilled') setUsualDishes(results[3].value.usual_dishes);
    if (results[4].status === 'fulfilled') setSuggestionGreeting(results[4].value.greeting);
    if (results[5].status === 'fulfilled') setProvider(results[5].value.agent_provider);
  };

  useEffect(() => {
    const groupParam = new URLSearchParams(window.location.search).get('group');
    if (groupParam) {
      setInitialGroupCode(groupParam.toUpperCase());
      setShowGroup(true);
    }
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then(async (res) => {
        setUser(res.user);
        await loadWorkspace();
      })
      .catch((err) => {
        // Only wipe session token when the server explicitly rejects auth (401).
        // Never log the user out on transient network errors or server wake-ups.
        if (err instanceof ApiError && err.status === 401) {
          setStoredToken(null);
          setUser(null);
        } else {
          setBannerError('Could not reach the server. Reload in a moment.');
        }
      })
      .finally(() => setBooting(false));
  }, []);

  // Live SSE order tracking subscription
  useEffect(() => {
    const token = getStoredToken();
    if (!user || !token || !activeOrder || activeOrder.status === 'DELIVERED' || activeOrder.status === 'CANCELLED') {
      return;
    }
    const es = new EventSource(
      `/api/orders/${encodeURIComponent(activeOrder.id)}/events?token=${encodeURIComponent(token)}`,
    );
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
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
    };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      setBannerError('Voice input requires Chrome or Edge.');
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
    setMobileTab('chat');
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
      onToolResult: (trace) => setLiveTools((prev) => [...prev, trace]),
      onToken: (chunk) => setLiveTokens((prev) => prev + chunk),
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
      setBannerError(err instanceof Error ? err.message : 'Could not update bag');
    }
  };

  const handlePreviewFromCart = async () => {
    setBannerError('');
    try {
      const res = await api.previewOrder();
      setPendingPreview(res.preview);
      setMobileTab('chat');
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
      setBannerError(err instanceof Error ? err.message : 'Could not preview order');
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
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F4F5F7]">
        <div className="flex items-center gap-2.5 text-[14px] text-[#646772]">
          <span className="w-6 h-6 rounded-md bg-[#D9381E] text-white font-display font-bold text-xs flex items-center justify-center">
            t
          </span>
          Loading twiggy...
        </div>
      </div>
    );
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
    'Spicy veg meal under ₹300 in 30 min, no peanuts',
    'Kuch spicy aur sasta veg dinner dikhao',
    'Light Jain lunch',
    'I want prawn curry',
    'Something nice',
  ];

  const activeStepIdx = activeOrder ? STATUS_STEPS.findIndex((s) => s.key === activeOrder.status) : -1;
  const dietLabel =
    user.diet === 'jain'
      ? 'Jain'
      : user.diet === 'veg'
        ? 'Veg'
        : user.diet === 'eggetarian'
          ? 'Eggetarian'
          : 'Non-veg';

  return (
    <div className="h-screen flex flex-col bg-white overflow-hidden">
      {/* Slim top header */}
      <header className="h-14 border-b border-[#E5E7EB] px-4 md:px-5 flex items-center justify-between shrink-0 bg-white">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-7 h-7 rounded-lg bg-[#D9381E] text-white font-display font-bold text-sm flex items-center justify-center shrink-0">
            t
          </span>
          <span className="font-display font-bold text-[16px] text-[#141519]">twiggy</span>
          <span className="hidden sm:inline-block h-4 w-px bg-[#E5E7EB]" />
          <button
            onClick={() => setShowProfile(true)}
            className="hidden sm:inline-flex items-center gap-1.5 text-[13px] text-[#646772] hover:text-[#141519] truncate cursor-pointer"
          >
            <span className="font-medium text-[#141519]">{user.city}</span>
            <span>{dietLabel}</span>
            {user.allergens.length > 0 && (
              <span className="text-[#991B1B] bg-[#FEF2F2] px-1.5 py-0.5 rounded text-[11px] font-medium">
                No {user.allergens.join(', ')}
              </span>
            )}
          </button>
        </div>

        <nav className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setShowCatalog(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-[#F4F5F7] text-[13px] font-medium text-[#141519] cursor-pointer"
          >
            <Store className="w-4 h-4 text-[#646772]" />
            <span className="hidden sm:inline">Menu</span>
          </button>
          <button
            onClick={() => setShowGroup(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-[#F4F5F7] text-[13px] font-medium text-[#141519] cursor-pointer"
          >
            <Users className="w-4 h-4 text-[#646772]" />
            <span className="hidden sm:inline">Group</span>
          </button>
          <button
            onClick={() => setShowProfile(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-[#F4F5F7] text-[13px] font-medium text-[#141519] cursor-pointer"
          >
            <User className="w-4 h-4 text-[#646772]" />
            <span className="hidden md:inline">{user.name.split(' ')[0]}</span>
          </button>
          <button
            onClick={handleResetChat}
            title="New conversation"
            className="p-2 rounded-lg hover:bg-[#F4F5F7] text-[#646772] hover:text-[#141519] cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            onClick={() => void handleLogout()}
            title="Sign out"
            className="p-2 rounded-lg hover:bg-[#FEF2F2] text-[#646772] hover:text-[#991B1B] cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </nav>
      </header>

      {/* Mobile tab bar */}
      <div className="flex lg:hidden border-b border-[#E5E7EB] bg-white shrink-0">
        <button
          onClick={() => setMobileTab('chat')}
          className={`flex-1 py-2.5 text-[13px] font-semibold border-b-2 cursor-pointer ${
            mobileTab === 'chat' ? 'border-[#141519] text-[#141519]' : 'border-transparent text-[#646772]'
          }`}
        >
          Genie
        </button>
        <button
          onClick={() => setMobileTab('bag')}
          className={`flex-1 py-2.5 text-[13px] font-semibold border-b-2 cursor-pointer ${
            mobileTab === 'bag' ? 'border-[#141519] text-[#141519]' : 'border-transparent text-[#646772]'
          }`}
        >
          Bag{cart && cart.item_count > 0 ? ` (${cart.item_count})` : ''}
        </button>
      </div>

      {bannerError && (
        <div className="bg-[#FEF2F2] border-b border-[#FECACA] text-[#991B1B] text-[13px] px-5 py-2 flex items-center justify-between shrink-0">
          <span>{bannerError}</span>
          <button onClick={() => setBannerError('')} className="font-semibold underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Main split layout */}
      <main className="flex-1 grid lg:grid-cols-12 min-h-0">
        {/* Center: Genie Conversation */}
        <section
          className={`${mobileTab === 'chat' ? 'flex' : 'hidden'} lg:flex lg:col-span-8 flex-col min-h-0 bg-white lg:border-r border-[#E5E7EB]`}
        >
          <div className="flex-1 overflow-y-auto px-4 md:px-10 py-6">
            <div className="max-w-[700px] mx-auto space-y-7">
              {messages.length === 0 && (
                <div className="pt-8 md:pt-14 pb-4">
                  <h1 className="font-display text-[32px] md:text-[38px] font-semibold leading-[1.12] text-[#141519] mb-3">
                    What sounds good, {user.name.split(' ')[0]}?
                  </h1>
                  <p className="text-[15px] text-[#646772] max-w-[54ch] leading-relaxed mb-7">
                    {suggestionGreeting || 'Ask in plain English or Hinglish. I check your diet, allergens, and delivery time before adding anything.'}
                  </p>
                  <div className="space-y-2 max-w-[560px]">
                    {starterPrompts.map((p) => (
                      <button
                        key={p}
                        onClick={() => void sendMessage(p)}
                        className="w-full text-left flex items-center justify-between px-4 py-3 rounded-xl border border-[#E5E7EB] hover:border-[#C7CAD1] hover:bg-[#FAFAFB] text-[14px] text-[#141519] transition cursor-pointer"
                      >
                        <span>{p}</span>
                        <Plus className="w-4 h-4 text-[#9CA0AA] shrink-0" />
                      </button>
                    ))}
                  </div>
                  <div className="mt-6 flex items-center gap-2 text-[12px] text-[#646772]">
                    <ShieldCheck className="w-4 h-4 text-[#15803D]" />
                    <span>Running on {provider}</span>
                  </div>
                </div>
              )}

              {messages.map((m) => (
                <div key={m.id}>
                  {m.role === 'user' ? (
                    <div className="flex justify-end">
                      <div className="max-w-[82%] bg-[#F4F5F7] text-[#141519] rounded-2xl rounded-br-sm px-4 py-2.5 text-[14px] leading-relaxed">
                        {m.content}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="text-[15px] text-[#141519] leading-[1.6] whitespace-pre-wrap max-w-[68ch]">
                        {renderInlineMarkdown(m.content)}
                      </div>

                      {m.tool_calls && m.tool_calls.length > 0 && <ToolTrace calls={m.tool_calls} />}

                      {m.dishes && m.dishes.length > 0 && (
                        <div className="mt-3 border border-[#E5E7EB] rounded-xl divide-y divide-[#F0F1F4] overflow-hidden max-w-[560px]">
                          {m.dishes.map((d) => (
                            <div
                              key={d.id}
                              className="px-4 py-3 flex items-center justify-between gap-3 bg-white hover:bg-[#FAFAFB]"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <VegMark type={d.veg_type} jain={d.jain_friendly} size={12} />
                                  <span className="text-[14px] font-medium text-[#141519] truncate">{d.name}</span>
                                </div>
                                <div className="flex items-center gap-3 mt-0.5 text-[12px] text-[#646772] tabular">
                                  <span className="font-medium text-[#141519]">₹{d.price}</span>
                                  <span className="inline-flex items-center gap-0.5">
                                    <Flame className="w-3 h-3 text-[#D9381E]" /> {d.spice_level}/5
                                  </span>
                                  {d.restaurant_name && <span className="truncate">{d.restaurant_name}</span>}
                                </div>
                              </div>
                              <button
                                onClick={() => void sendMessage(`order ${d.name}`)}
                                className="px-3 py-1.5 rounded-lg border border-[#D4D6DC] hover:border-[#141519] text-[12px] font-semibold text-[#141519] shrink-0 cursor-pointer"
                              >
                                Select
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {m.preview && pendingPreview?.confirmation_id === m.preview.confirmation_id && (
                        <div
                          className={`mt-3 rounded-2xl border p-4 max-w-[460px] ${
                            m.preview.requires_high_value_confirmation
                              ? 'bg-[#FFFBEB] border-[#FCD34D]'
                              : 'bg-[#FAFAFB] border-[#E5E7EB]'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-[14px] font-semibold text-[#141519]">{m.preview.restaurant_name}</span>
                            <span className="text-[15px] font-bold text-[#141519] tabular">₹{m.preview.total}</span>
                          </div>
                          <div className="text-[12px] text-[#646772] mb-3 tabular">
                            Estimated delivery {m.preview.estimated_eta_minutes} min to {m.preview.delivery_address}
                          </div>
                          <div className="receipt-divider pt-3 flex items-center gap-2">
                            <button
                              onClick={() => void sendMessage('yes')}
                              className="flex-1 py-2 rounded-lg bg-[#D9381E] hover:bg-[#BF2E17] text-white text-[13px] font-semibold cursor-pointer"
                            >
                              {m.preview.requires_high_value_confirmation
                                ? `Confirm ₹${m.preview.total}`
                                : 'Confirm order'}
                            </button>
                            <button
                              onClick={() => void sendMessage('no')}
                              className="px-3.5 py-2 rounded-lg bg-white border border-[#D4D6DC] text-[#141519] text-[13px] font-medium hover:bg-[#F4F5F7] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}

                      {m.quick_replies && m.quick_replies.length > 0 && (
                        <div className="pt-1 flex flex-wrap gap-1.5">
                          {m.quick_replies.map((qr) => (
                            <button
                              key={qr}
                              onClick={() => void sendMessage(qr)}
                              className="text-[12px] font-medium px-3 py-1.5 rounded-full bg-white border border-[#E5E7EB] hover:border-[#141519] text-[#141519] transition cursor-pointer"
                            >
                              {qr}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {sending && (
                <div className="space-y-2">
                  {liveTokens ? (
                    <div className="text-[15px] text-[#141519] leading-[1.6] whitespace-pre-wrap max-w-[68ch]">
                      {renderInlineMarkdown(liveTokens)}
                      <span className="inline-block w-1.5 h-4 bg-[#D9381E] animate-pulse ml-1 align-middle" />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-[13px] text-[#646772]">
                      <span className="w-2 h-2 rounded-full bg-[#D9381E] animate-pulse" />
                      Checking restaurants and safety rules...
                    </div>
                  )}
                  {liveTools.length > 0 && <ToolTrace calls={liveTools} />}
                </div>
              )}
              <div ref={chatEndRef} />
            </div>
          </div>

          {/* Floating pill composer */}
          <div className="px-4 md:px-10 pb-4 pt-2 bg-white shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage();
              }}
              className="max-w-[700px] mx-auto flex items-center gap-1.5 rounded-2xl border border-[#D4D6DC] bg-white px-2 py-1.5 focus-within:border-[#141519] transition"
            >
              <button
                type="button"
                onClick={toggleVoiceInput}
                title={listening ? 'Stop voice input' : 'Speak your order'}
                className={`p-2 rounded-xl transition cursor-pointer ${
                  listening ? 'bg-[#D9381E] text-white' : 'text-[#646772] hover:bg-[#F4F5F7] hover:text-[#141519]'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setVoiceOut((v) => !v)}
                title={voiceOut ? 'Mute replies' : 'Read replies aloud'}
                className={`p-2 rounded-xl transition cursor-pointer ${
                  voiceOut ? 'bg-[#F4F5F7] text-[#141519]' : 'text-[#9CA0AA] hover:bg-[#F4F5F7] hover:text-[#141519]'
                }`}
              >
                {voiceOut ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={sending}
                placeholder="Ask Genie for food, budget, spice level, or edits"
                className="flex-1 bg-transparent px-2 py-1.5 text-[14px] text-[#141519] placeholder:text-[#9CA0AA] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                aria-label="Send message"
                className="w-9 h-9 rounded-xl bg-[#D9381E] hover:bg-[#BF2E17] text-white flex items-center justify-center transition cursor-pointer disabled:bg-[#E5E7EB] disabled:text-[#9CA0AA]"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            </form>
          </div>
        </section>

        {/* Right: Calm Bag & Live Order Status */}
        <aside
          className={`${mobileTab === 'bag' ? 'block' : 'hidden'} lg:block lg:col-span-4 bg-[#FAFAFB] overflow-y-auto p-5 space-y-6`}
        >
          {/* Bag section */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display font-semibold text-[16px] text-[#141519]">
                Your bag{cart && cart.item_count > 0 ? ` (${cart.item_count})` : ''}
              </h2>
              {cart && cart.items.length > 0 && (
                <button
                  onClick={() => void api.clearCart().then((r) => { setCart(r.cart); setPendingPreview(null); })}
                  className="text-[12px] text-[#646772] hover:text-[#991B1B] cursor-pointer"
                >
                  Clear bag
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <div className="rounded-2xl bg-white border border-[#E5E7EB] p-6 text-center">
                <ShoppingBag className="w-6 h-6 text-[#C7CAD1] mx-auto mb-2" />
                <div className="text-[14px] font-medium text-[#141519]">Your bag is empty</div>
                <p className="text-[12px] text-[#646772] mt-1 mb-4">Ask Genie or browse the menu to add dishes.</p>
                <button
                  onClick={() => setShowCatalog(true)}
                  className="px-4 py-2 rounded-lg border border-[#D4D6DC] bg-white hover:border-[#141519] text-[13px] font-semibold text-[#141519] cursor-pointer"
                >
                  Browse menu
                </button>
              </div>
            ) : (
              <div className="rounded-2xl bg-white border border-[#E5E7EB] p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 pb-3 border-b border-[#F0F1F4]">
                  <div>
                    <div className="text-[14px] font-semibold text-[#141519]">{cart.restaurant_name}</div>
                    <div className="text-[12px] text-[#646772] inline-flex items-center gap-1 mt-0.5 tabular">
                      <Clock className="w-3.5 h-3.5" /> {cart.estimated_eta_minutes} min, {cart.distance_km} km
                    </div>
                  </div>
                  <span className={`text-[12px] font-medium ${cart.restaurant_is_open ? 'text-[#15803D]' : 'text-[#991B1B]'}`}>
                    {cart.restaurant_is_open ? 'Open' : 'Closed'}
                  </span>
                </div>

                <div className="space-y-3">
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-start gap-2">
                        <div className="mt-1">
                          <VegMark type={item.veg_type} jain={item.jain_friendly} size={12} />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[#141519] truncate">{item.name}</div>
                          <div className="text-[11px] text-[#646772] tabular">₹{item.unit_price} each</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="flex items-center border border-[#E5E7EB] rounded-lg bg-white">
                          <button
                            onClick={() => void handleQtyChange(item.dish_id, item.quantity - 1)}
                            className="w-7 h-7 flex items-center justify-center text-[#646772] hover:text-[#141519] cursor-pointer"
                          >
                            {item.quantity === 1 ? <Trash2 className="w-3 h-3" /> : <Minus className="w-3 h-3" />}
                          </button>
                          <span className="w-5 text-center text-[12px] font-semibold tabular">{item.quantity}</span>
                          <button
                            onClick={() => void handleQtyChange(item.dish_id, item.quantity + 1)}
                            className="w-7 h-7 flex items-center justify-center text-[#15803D] hover:bg-[#F0FDF4] cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        <span className="w-11 text-right text-[13px] font-medium tabular">₹{item.line_total}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="receipt-divider pt-3 space-y-1.5 text-[13px] text-[#646772] tabular">
                  <div className="flex justify-between"><span>Item total</span><span>₹{cart.subtotal}</span></div>
                  <div className="flex justify-between"><span>Delivery fee</span><span>{cart.delivery_fee === 0 ? 'Free' : `₹${cart.delivery_fee}`}</span></div>
                  <div className="flex justify-between"><span>GST (5%)</span><span>₹{cart.tax}</span></div>
                  <div className="flex justify-between font-bold text-[#141519] text-[14px] pt-1.5"><span>To pay</span><span>₹{cart.total}</span></div>
                </div>

                {cart.exceeds_high_value_threshold && (
                  <div className="rounded-lg bg-[#FFFBEB] border border-[#FCD34D] text-[#92400E] text-[12px] px-3 py-2">
                    Over ₹2,000. You will be asked to confirm twice before placing.
                  </div>
                )}

                {pendingPreview ? (
                  <button
                    onClick={() => void handleConfirmPreview(pendingPreview)}
                    className="w-full py-2.5 rounded-lg bg-[#D9381E] hover:bg-[#BF2E17] text-white text-[13px] font-semibold cursor-pointer"
                  >
                    Place order (₹{pendingPreview.total})
                  </button>
                ) : (
                  <button
                    onClick={() => void handlePreviewFromCart()}
                    className="w-full py-2.5 rounded-lg bg-[#141519] hover:bg-[#2A2C34] text-white text-[13px] font-semibold cursor-pointer"
                  >
                    Review and confirm
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Live Order Tracker */}
          {activeOrder && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-display font-semibold text-[16px] text-[#141519]">Order status</h2>
                <span className="text-[12px] text-[#646772] tabular">{activeOrder.id}</span>
              </div>

              <div className="rounded-2xl bg-white border border-[#E5E7EB] p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 pb-3 border-b border-[#F0F1F4]">
                  <div>
                    <div className="text-[14px] font-semibold text-[#141519]">{activeOrder.restaurant_name}</div>
                    <div className="text-[12px] text-[#646772] tabular">₹{activeOrder.total}, ETA {activeOrder.estimated_eta_minutes} min</div>
                  </div>
                  {activeOrder.status === 'CANCELLED' ? (
                    <XCircle className="w-5 h-5 text-[#B91C1C]" />
                  ) : activeOrder.status === 'DELIVERED' ? (
                    <CheckCircle2 className="w-5 h-5 text-[#15803D]" />
                  ) : activeOrder.status === 'OUT_FOR_DELIVERY' ? (
                    <Bike className="w-5 h-5 text-[#D9381E]" />
                  ) : (
                    <ChefHat className="w-5 h-5 text-[#D9381E]" />
                  )}
                </div>

                {activeOrder.status === 'CANCELLED' ? (
                  <div className="text-[13px] text-[#991B1B] font-medium">This order was cancelled.</div>
                ) : (
                  <ol className="space-y-2.5">
                    {STATUS_STEPS.map((st, idx) => {
                      const done = idx <= activeStepIdx;
                      const current = idx === activeStepIdx;
                      const ev = activeOrder.events.find((e) => e.status === st.key);
                      return (
                        <li key={st.key} className="flex items-start gap-2.5 text-[13px]">
                          <span
                            className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                              done ? (current ? 'bg-[#D9381E]' : 'bg-[#15803D]') : 'bg-[#E5E7EB]'
                            }`}
                          />
                          <div className="flex-1 flex items-center justify-between gap-2">
                            <span className={done ? 'font-medium text-[#141519]' : 'text-[#9CA0AA]'}>
                              {st.label}
                            </span>
                            {ev && (
                              <span className="text-[11px] text-[#9CA0AA] tabular">
                                {new Date(ev.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}

                {activeOrder.status !== 'DELIVERED' && activeOrder.status !== 'CANCELLED' && (
                  <div className="flex gap-2 pt-2 border-t border-[#F0F1F4]">
                    <button
                      onClick={() => void handleAdvanceOrder(activeOrder.id)}
                      className="flex-1 py-2 rounded-lg bg-[#F4F5F7] hover:bg-[#E5E7EB] text-[#141519] text-[12px] font-semibold cursor-pointer"
                    >
                      Simulate next step
                    </button>
                    <button
                      onClick={() => void handleCancelOrder(activeOrder.id)}
                      className="px-3.5 py-2 rounded-lg border border-[#E5E7EB] text-[#991B1B] hover:bg-[#FEF2F2] text-[12px] font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Preference memory */}
          {usualDishes.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-[13px] font-semibold text-[#141519]">Order again</h3>
                <button
                  onClick={() => void sendMessage('order my usual')}
                  className="text-[12px] font-medium text-[#D9381E] hover:underline cursor-pointer"
                >
                  Add usual
                </button>
              </div>
              <div className="rounded-2xl bg-white border border-[#E5E7EB] divide-y divide-[#F0F1F4] overflow-hidden">
                {usualDishes.slice(0, 3).map((u) => (
                  <button
                    key={u.dish_id}
                    onClick={() => void handleManualAdd(u.dish_id).catch((e) => setBannerError(e.message))}
                    className="w-full text-left flex items-center justify-between px-3.5 py-2.5 hover:bg-[#FAFAFB] transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[#141519] truncate">{u.name}</div>
                      <div className="text-[11px] text-[#646772] truncate">{u.restaurant_name}</div>
                    </div>
                    <span className="text-[13px] font-semibold text-[#141519] tabular shrink-0">₹{u.unit_price}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {pastOrders.length > 1 && (
            <div>
              <h3 className="text-[13px] font-semibold text-[#141519] mb-2">Recent orders</h3>
              <div className="space-y-1">
                {pastOrders.slice(0, 4).map((o) => (
                  <button
                    key={o.id}
                    onClick={() => setActiveOrder(o)}
                    className="w-full text-left flex items-center justify-between text-[12px] px-3 py-2 rounded-lg hover:bg-white transition cursor-pointer"
                  >
                    <span className="font-medium text-[#141519] truncate">{o.restaurant_name}</span>
                    <span className="text-[#646772] tabular shrink-0">₹{o.total}</span>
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
          initialCode={initialGroupCode}
          onClose={() => {
            setShowGroup(false);
            setInitialGroupCode(null);
          }}
        />
      )}
    </div>
  );
}
