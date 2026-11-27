'use client';

import { useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import {
  ArrowRight,
  Eye,
  EyeOff,
  Mail,
  Lock,
  ShieldCheck,
  Shield,
  Info,
  Check,
  Zap,
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface DemoRole {
  id: 'admin' | 'operator' | 'auditor';
  label: string;
  email: string;
  pass: string;
  desc: string;
  badgeClass: string;
  icon: React.ComponentType<{ className?: string }>;
}

const DEMO_ROLES: DemoRole[] = [
  {
    id: 'admin',
    label: 'Admin',
    email: 'admin@reflex.local',
    pass: 'AdminPass123!',
    desc: 'Full governance, caps & policies',
    badgeClass: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
    icon: ShieldCheck,
  },
  {
    id: 'operator',
    label: 'Operator',
    email: 'operator@reflex.local',
    pass: 'OperatorPass123!',
    desc: 'Instances, tools & killswitches',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
    icon: Shield,
  },
  {
    id: 'auditor',
    label: 'Auditor',
    email: 'auditor@reflex.local',
    pass: 'AuditorPass123!',
    desc: 'Read-only telemetry & audit logs',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
    icon: Info,
  },
];

export function LoginView() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Please provide both email and password.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await login(trimmedEmail, password);
    } catch (err: any) {
      setError(err.message || 'Authentication failed. Please verify credentials.');
    } finally {
      setLoading(false);
    }
  };

  const handleSelectDemo = (role: DemoRole) => {
    setSelectedRole(role.id);
    setEmail(role.email);
    setPassword(role.pass);
    setError(null);
  };

  return (
    <div className="min-h-screen bg-bg-deep text-ink-primary flex flex-col items-center justify-center p-4 font-sans antialiased selection:bg-accent/30 selection:text-white">
      <div className="w-full max-w-[400px] flex flex-col gap-5">
        {/* Brand Header — Matches AppShell sidebar branding */}
        <div className="flex items-center justify-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center">
            <Zap className="h-4 w-4 text-white fill-white" />
          </div>
          <div>
            <div className="font-bold text-sm text-white tracking-[0.08em] leading-none">
              REFLEX
            </div>
            <div className="text-[10px] text-ink-secondary mt-0.5">
              AI Governance Control Plane
            </div>
          </div>
        </div>

        {/* Sign-in panel — uses exact dashboard .glass card surface */}
        <div className="glass rounded-xl p-6">
          <h2 className="text-sm font-medium text-ink-primary pb-3 mb-4 border-b border-white/[0.06]">
            Sign in
          </h2>

          {error && (
            <div className="mb-4 p-2.5 rounded-lg bg-signal-stopped/10 border border-signal-stopped/25 font-sans text-xs text-signal-stopped flex items-start gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-signal-stopped shrink-0 mt-1.5" />
              <span className="flex-1 leading-relaxed">{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Email Field */}
            <div className="space-y-1.5">
              <label className="block text-xs text-ink-secondary">
                Email
              </label>
              <div className="relative">
                <Mail className="w-3.5 h-3.5 text-ink-secondary/60 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setSelectedRole(null);
                  }}
                  placeholder="operator@reflex.local"
                  className="w-full h-9 bg-white/[0.025] border border-white/[0.08] focus:border-accent/60 rounded-lg pl-9 pr-3 font-mono text-xs text-ink-primary placeholder:text-ink-secondary/40 outline-none transition-colors"
                  required
                />
              </div>
            </div>

            {/* Password Field */}
            <div className="space-y-1.5">
              <label className="block text-xs text-ink-secondary">
                Password
              </label>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-ink-secondary/60 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setSelectedRole(null);
                  }}
                  placeholder="••••••••••••"
                  className="w-full h-9 bg-white/[0.025] border border-white/[0.08] focus:border-accent/60 rounded-lg pl-9 pr-9 font-mono text-xs text-ink-primary placeholder:text-ink-secondary/40 outline-none transition-colors"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-secondary/60 hover:text-ink-primary p-1 transition-colors cursor-pointer"
                  tabIndex={-1}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Sign In Button — matches dashboard primary CTA language */}
            <button
              type="submit"
              disabled={loading}
              className="w-full h-9 border border-accent/35 bg-accent/15 hover:bg-accent/25 text-accent font-mono text-xs font-medium px-4 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 border-2 border-accent/30 border-t-accent rounded-full animate-spin" />
                  Signing in...
                </span>
              ) : (
                <>
                  <span>Sign in</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </form>

          {/* Demo Accounts Section */}
          <div className="mt-5 pt-4 border-t border-white/[0.06] space-y-2">
            <div className="flex items-center justify-between text-[11px] text-ink-secondary">
              <span>Demo accounts</span>
              <span className="text-ink-secondary/60">Click to auto-fill</span>
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              {DEMO_ROLES.map((role) => {
                const Icon = role.icon;
                const isSelected = selectedRole === role.id;
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => handleSelectDemo(role)}
                    className={cn(
                      'w-full flex items-center justify-between px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer',
                      isSelected
                        ? 'border-accent/40 bg-accent/10'
                        : 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.05] hover:border-white/[0.12]'
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={cn('px-1.5 py-0.5 rounded border font-mono text-[10px] font-semibold uppercase flex items-center gap-1 shrink-0', role.badgeClass)}>
                        <Icon className="w-2.5 h-2.5" /> {role.label}
                      </span>
                      <div className="min-w-0">
                        <div className="font-mono text-[11px] text-ink-primary truncate">
                          {role.email}
                        </div>
                        <div className="text-[11px] text-ink-secondary truncate">
                          {role.desc}
                        </div>
                      </div>
                    </div>

                    <div className="pl-2 shrink-0">
                      {isSelected && <Check className="w-3.5 h-3.5 text-accent" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
