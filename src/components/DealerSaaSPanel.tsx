import React, { useEffect, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  KeyRound,
  LogOut,
  Mail,
  Palette,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type { CarConfig, TenantBranding } from '../types/car';

interface DealerSaaSPanelProps {
  onAuthChange?: (tenant: TenantBranding | null) => void;
}

interface DealerSessionResponse {
  user: { id: string; email: string; role: string };
  tenant: TenantBranding;
}

export const DealerSaaSPanel: React.FC<DealerSaaSPanelProps> = ({ onAuthChange }) => {
  const [session, setSession] = useState<DealerSessionResponse | null>(null);
  const [cars, setCars] = useState<CarConfig[]>([]);
  const [teamUsers, setTeamUsers] = useState<Array<{ id: string; email: string; role: string }>>([]);
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [email, setEmail] = useState('');
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [sendingLink, setSendingLink] = useState(false);

  // Branding & Embed form state
  const [brandName, setBrandName] = useState('Madrid Ocasión VO');
  const [accentColor, setAccentColor] = useState('#c8a24f');
  const [ctaLabel, setCtaLabel] = useState('Contactar / Pedir Prueba');
  const [ctaUrl, setCtaUrl] = useState('https://wa.me/34688824146');
  const [domainsInput, setDomainsInput] = useState('https://www.madridocasion.es');
  const [embedCarSlug, setEmbedCarSlug] = useState('audi-r8-v10-performance');
  const [copiedType, setCopiedType] = useState<'iframe' | 'script' | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const loadDealerState = async () => {
    try {
      const meRes = await fetch('/api/auth/me', { credentials: 'include' });
      if (!meRes.ok) {
        setSession(null);
        onAuthChange?.(null);
        return;
      }
      const meData = (await meRes.json()) as DealerSessionResponse;
      setSession(meData);
      onAuthChange?.(meData.tenant);
      setBrandName(meData.tenant.name);
      setAccentColor(meData.tenant.accentColor || '#c8a24f');
      setCtaLabel(meData.tenant.ctaLabel || 'Contact / Book Test Drive');
      setCtaUrl(meData.tenant.ctaUrl || '');
      setDomainsInput((meData.tenant.allowedDomains ?? []).join(', '));

      const [carsRes, usersRes] = await Promise.all([
        fetch('/api/dealer/cars', { credentials: 'include' }),
        fetch('/api/dealer/users', { credentials: 'include' }),
      ]);
      if (carsRes.ok) {
        const carsData = (await carsRes.json()) as { cars: CarConfig[] };
        setCars(carsData.cars);
        if (carsData.cars[0]?.id) setEmbedCarSlug(carsData.cars[0].id);
      }
      if (usersRes.ok) {
        const usersData = (await usersRes.json()) as {
          users: Array<{ id: string; email: string; role: string }>;
        };
        setTeamUsers(usersData.users);
      }
    } catch {
      // Static-only local dev fallback
    }
  };

  useEffect(() => {
    loadDealerState();
  }, []);

  const handleRequestMagicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingLink(true);
    setAuthMsg(null);
    try {
      const res = await fetch('/api/auth/magic-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      setAuthMsg(data.message || data.error || 'Check your inbox for the sign-in link.');
    } catch {
      setAuthMsg('Magic-link API unavailable in static-only preview.');
    } finally {
      setSendingLink(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    setSession(null);
    onAuthChange?.(null);
  };

  const handleStatusChange = async (carId: string, nextStatus: 'active' | 'sold' | 'archived') => {
    setStatusNotice(null);
    const res = await fetch(`/api/dealer/cars/${encodeURIComponent(carId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ status: nextStatus }),
    });
    const data = (await res.json()) as { message?: string; error?: string };
    if (!res.ok) {
      setStatusNotice(data.message || 'Unable to update vehicle status.');
      return;
    }
    setStatusNotice(`Vehicle marked as ${nextStatus}.`);
    await loadDealerState();
  };

  const handleSoftDelete = async (carId: string) => {
    const res = await fetch(`/api/dealer/cars/${encodeURIComponent(carId)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) {
      setStatusNotice('Vehicle deleted. R2 media will be purged automatically after 30 days.');
      await loadDealerState();
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    const allowedDomains = domainsInput
      .split(/[\s,]+/)
      .map((d) => d.trim())
      .filter(Boolean);
    const res = await fetch('/api/dealer/branding', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        name: brandName,
        accentColor,
        ctaLabel,
        ctaUrl,
        allowedDomains,
      }),
    });
    if (res.ok) {
      setStatusNotice('White-label branding & CSP allowed domains saved.');
      await loadDealerState();
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusNotice(null);
    const res = await fetch('/api/dealer/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email: newMemberEmail }),
    });
    const data = (await res.json()) as { message?: string; email?: string };
    if (!res.ok) {
      setStatusNotice(data.message || 'Could not authorize email.');
      return;
    }
    setNewMemberEmail('');
    setStatusNotice(`Authorized ${data.email} to sign in.`);
    await loadDealerState();
  };

  const handleRemoveUser = async (id: string) => {
    setStatusNotice(null);
    const res = await fetch(`/api/dealer/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    const data = (await res.json()) as { message?: string };
    if (!res.ok) {
      setStatusNotice(data.message || 'Unable to remove login email.');
      return;
    }
    setStatusNotice('Login email removed.');
    await loadDealerState();
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://car-showroom-360.fl400.workers.dev';
  const tenantSlug = session?.tenant.slug || 'madrid-ocasion-vo';
  const iframeSnippet = `<iframe src="${origin}/embed/${tenantSlug}/${embedCarSlug}" style="width:100%;height:620px;border:0;border-radius:16px;" allow="fullscreen; gyroscope; accelerometer" allowfullscreen loading="lazy"></iframe>`;
  const scriptSnippet = `<script src="${origin}/embed.js" data-tenant="${tenantSlug}" data-car="${embedCarSlug}" data-height="620px"></script>`;

  const copySnippet = (type: 'iframe' | 'script', text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedType(type);
    setTimeout(() => setCopiedType(null), 2000);
  };

  return (
    <div className="space-y-5">
      {/* Cloud Account & Slot Enforcement Bar */}
      <div className="rounded-3xl border border-[#c8a24f]/30 bg-zinc-950/90 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-[#c8a24f]" />
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-[0.16em] text-white">
                Cloud Dealer Account & White-Label Embeds
              </h2>
              <p className="text-xs text-zinc-400">
                {session
                  ? `Signed in as ${session.user.email} · Plan: ${session.tenant.subscriptionStatus?.toUpperCase()} (${session.tenant.activeSlots ?? 0} / ${session.tenant.maxCarSlots ?? 10} active slots)`
                  : 'Sign in with a passwordless magic link to persist vehicles to D1/R2 and manage white-label branding.'}
              </p>
            </div>
          </div>

          {session && (
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3.5 py-1.5 text-xs text-zinc-300 hover:border-[#c8a24f] hover:text-white cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          )}
        </div>

        {!session && (
          <form onSubmit={handleRequestMagicLink} className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="lucapc94@gmail.com"
                className="w-full rounded-full border border-white/15 bg-black py-2 pl-9 pr-4 text-xs text-white placeholder:text-zinc-500 focus:border-[#c8a24f] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={sendingLink}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#c8a24f] px-4 py-2 text-xs font-semibold uppercase tracking-wider text-black hover:bg-[#d4af37] disabled:opacity-50 cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {sendingLink ? 'Sending...' : 'Send Magic Link'}
            </button>
          </form>
        )}

        {authMsg && <p className="text-xs text-[#e5c97b]">{authMsg}</p>}
        {statusNotice && <p className="text-xs text-emerald-300">{statusNotice}</p>}

        {/* Active / Sold / Archived Inventory Controls (when authenticated) */}
        {session && cars.length > 0 && (
          <div className="border-t border-white/10 pt-4 space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
              Published D1 Inventory ({session.tenant.activeSlots ?? 0} / {session.tenant.maxCarSlots ?? 10} Active Slots)
            </p>
            <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/70">
              {cars.map((car) => (
                <div key={car.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                  <div>
                    <span className="font-medium text-white">
                      {car.year} {car.make} {car.model}
                    </span>{' '}
                    <span className="font-mono text-zinc-400">({car.id})</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {(['active', 'sold', 'archived'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => handleStatusChange(car.id, st)}
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider cursor-pointer ${
                          car.status === st
                            ? 'bg-[#c8a24f] text-black'
                            : 'border border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => handleSoftDelete(car.id)}
                      title="Delete (30-day R2 cleanup)"
                      className="rounded-full border border-rose-500/30 p-1 text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Authorized Login Emails (Team & Customer) */}
        {session && (
          <div className="border-t border-white/10 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-300">
                <Users className="h-3.5 w-3.5 text-[#c8a24f]" />
                Authorized Login Emails (Team &amp; Customer)
              </div>
              <span className="text-[11px] text-zinc-500">
                Tip: Until a custom domain is verified in Resend, magic links only deliver to your Resend signup email (lucapc94@gmail.com).
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {teamUsers.map((u) => (
                <div
                  key={u.id}
                  className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/80 px-3 py-1 text-xs text-zinc-200"
                >
                  <span>{u.email}</span>
                  <span className="text-[10px] uppercase tracking-wider text-[#c8a24f]">
                    {u.role}
                  </span>
                  {u.id !== session.user.id && (
                    <button
                      type="button"
                      onClick={() => handleRemoveUser(u.id)}
                      title="Remove authorized email"
                      className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <form onSubmit={handleAddUser} className="flex flex-wrap items-center gap-2">
              <input
                type="email"
                required
                value={newMemberEmail}
                onChange={(e) => setNewMemberEmail(e.target.value)}
                placeholder="customer@dealership.es"
                className="flex-1 min-w-[220px] rounded-full border border-white/15 bg-black px-3.5 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:border-[#c8a24f] focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-full border border-[#c8a24f]/50 bg-[#c8a24f]/15 px-3.5 py-1.5 text-xs font-semibold text-[#e5c97b] hover:bg-[#c8a24f] hover:text-black transition cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Add Email
              </button>
            </form>
          </div>
        )}

        {/* White-Label Branding Settings (when authenticated) */}
        {session && (
          <form onSubmit={handleSaveBranding} className="border-t border-white/10 pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-xs space-y-1">
              <span className="text-zinc-400 flex items-center gap-1">
                <Palette className="h-3 w-3 text-[#c8a24f]" /> Accent Color
              </span>
              <input
                type="color"
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                className="h-9 w-full rounded-xl border border-white/15 bg-black p-1 cursor-pointer"
              />
            </label>
            <label className="text-xs space-y-1">
              <span className="text-zinc-400">CTA Label</span>
              <input
                type="text"
                value={ctaLabel}
                onChange={(e) => setCtaLabel(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-xs text-white"
              />
            </label>
            <label className="text-xs space-y-1">
              <span className="text-zinc-400">CTA Link (WhatsApp / Booking)</span>
              <input
                type="url"
                value={ctaUrl}
                onChange={(e) => setCtaUrl(e.target.value)}
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-xs text-white"
              />
            </label>
            <label className="text-xs space-y-1">
              <span className="text-zinc-400">Allowed Embed Domains (CSP)</span>
              <input
                type="text"
                value={domainsInput}
                onChange={(e) => setDomainsInput(e.target.value)}
                placeholder="https://www.madridocasion.es"
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-xs text-white"
              />
            </label>
            <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
              <button
                type="submit"
                className="rounded-full bg-[#c8a24f] px-4 py-1.5 text-xs font-semibold uppercase tracking-wider text-black hover:bg-[#d4af37] cursor-pointer"
              >
                Save White-Label Settings
              </button>
            </div>
          </form>
        )}

        {/* Embed Code Generator (iframe + script) */}
        <div className="border-t border-white/10 pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-[#e5c97b]">
              <Code2 className="h-4 w-4" />
              White-Label Embed Snippets
            </div>
            <input
              type="text"
              value={embedCarSlug}
              onChange={(e) => setEmbedCarSlug(e.target.value)}
              placeholder="vehicle-slug"
              className="rounded-full border border-white/15 bg-black px-3 py-1 font-mono text-xs text-zinc-200"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="rounded-2xl border border-white/10 bg-black p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-400">
                <span>Responsive &lt;iframe&gt;</span>
                <button
                  type="button"
                  onClick={() => copySnippet('iframe', iframeSnippet)}
                  className="inline-flex items-center gap-1 text-[#c8a24f] hover:underline cursor-pointer"
                >
                  {copiedType === 'iframe' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedType === 'iframe' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="overflow-x-auto text-[11px] text-zinc-300 font-mono whitespace-pre-wrap break-all">
                {iframeSnippet}
              </pre>
            </div>

            <div className="rounded-2xl border border-white/10 bg-black p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-400">
                <span>Drop-in &lt;script&gt;</span>
                <button
                  type="button"
                  onClick={() => copySnippet('script', scriptSnippet)}
                  className="inline-flex items-center gap-1 text-[#c8a24f] hover:underline cursor-pointer"
                >
                  {copiedType === 'script' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedType === 'script' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="overflow-x-auto text-[11px] text-zinc-300 font-mono whitespace-pre-wrap break-all">
                {scriptSnippet}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
