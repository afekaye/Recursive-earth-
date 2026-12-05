import React, { useEffect, useState } from 'react';
import { Lock, ShieldCheck, KeyRound, ArrowRight, AlertTriangle, Eye, EyeOff } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { EcosystemUser, PlatformPolicies } from '../types/recursiveEarth';

interface BootstrapStatus {
  envPasscodeActive: boolean;
  ownerClaimed: boolean;
  ownerEmail: string;
  claimSecretConfigured: boolean;
}

interface AuthGateProps {
  downloadPrompt?: boolean;
  onAuthenticated: (payload: {
    user: EcosystemUser;
    policies: PlatformPolicies;
    login_coin?: { awarded: boolean; amount: number; reason: string } | null;
  }) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ downloadPrompt = false, onAuthenticated }) => {
  const [status, setStatus] = useState<BootstrapStatus | null>(null);
  const [mode, setMode] = useState<'login' | 'claim'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [claimSecret, setClaimSecret] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiRequest<BootstrapStatus>('/api/auth/bootstrap-status')
      .then((res) => {
        setStatus(res);
        setEmail(res.ownerEmail);
        if (!res.envPasscodeActive && !res.ownerClaimed && res.claimSecretConfigured) {
          setMode('claim');
        } else {
          setMode('login');
        }
      })
      .catch(() => {
        setStatus({
          envPasscodeActive: false,
          ownerClaimed: true,
          ownerEmail: '',
          claimSecretConfigured: false,
        });
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'claim') {
      if (password.length < 8) {
        setError('Owner password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      if (claimSecret.length < 32) {
        setError('Enter the one-time Owner claim secret configured by the server (minimum 32 characters).');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = mode === 'claim' ? '/api/auth/claim-owner' : '/api/auth/login';
      const data = await apiRequest<{
        token: string;
        user: EcosystemUser;
        policies: PlatformPolicies;
        login_coin?: { awarded: boolean; amount: number; reason: string } | null;
      }>(endpoint, {
        method: 'POST',
        body: { email, password, ...(mode === 'claim' ? { claim_secret: claimSecret } : {}) },
      });
      setAuthToken(data.token);
      onAuthenticated({ user: data.user, policies: data.policies, login_coin: data.login_coin || null });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#07090E] text-slate-100 flex flex-col">
      {/* Minimal Header */}
      <header className="flex items-center justify-between gap-8 px-8 py-5 border-b border-slate-800/80">
        <span className="font-display text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
          Recursive Earth
        </span>
        <div className="hidden sm:flex items-center gap-4 text-xs text-slate-400">
          <span>Sovereign Research Ecosystem</span>
          <span aria-hidden="true">·</span>
          <span>Server-Enforced RLS Governance</span>
        </div>
      </header>

      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 items-stretch max-w-[1440px] w-full mx-auto">
        {/* Visual Identity Column */}
        <section className="lg:col-span-7 flex flex-col justify-between p-8 lg:p-14 border-b lg:border-b-0 lg:border-r border-slate-800/80">
          <div className="max-w-2xl">
            <p className="text-xs font-mono uppercase tracking-wider text-cyan-400 mb-4">
              Core Platform · Identity &amp; Access Gate
            </p>
            <h1 className="font-display text-4xl lg:text-5xl font-bold tracking-tight text-slate-50 leading-[1.12] [text-wrap:balance] mb-5">
              Self-evolving architecture governed by verified owner authority.
            </h1>
            <p className="text-base text-slate-400 leading-relaxed max-w-xl">
              Authorized participants collaborate across quantum computation, clean-room reverse
              engineering, and descendant application lineages with strict server-side permission
              boundaries.
            </p>
          </div>

          <div className="mt-10 rounded-xl overflow-hidden border border-slate-800 bg-[#0D111A]">
            <div className="aspect-video w-full bg-gradient-to-br from-slate-900 via-[#0D111A] to-cyan-950/30 relative">
              <img
                src="/src/assets/images/recursive_earth_core_1795870514535.jpg"
                alt="Recursive Earth modular biosphere and computation lattice"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#07090E]/90 via-transparent to-transparent" />
              <div className="absolute bottom-4 left-5 right-5 flex flex-wrap items-center gap-3 text-xs text-slate-300">
                <span>Descendant Forge</span>
                <span aria-hidden="true">·</span>
                <span>Qiskit Simulation &amp; Mitigation</span>
                <span aria-hidden="true">·</span>
                <span>Authorized Reverse Engineering</span>
                <span aria-hidden="true">·</span>
                <span>AFEKAYE Owner Intelligence</span>
              </div>
            </div>
          </div>
        </section>

        {/* Authentication Column */}
        <section className="lg:col-span-5 flex flex-col justify-center p-8 lg:p-14 bg-[#0B0E17]">
          <div className="w-full max-w-md mx-auto">
            {status && !status.envPasscodeActive && !status.ownerClaimed && status.claimSecretConfigured && (
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg mb-6">
                <button
                  type="button"
                  onClick={() => {
                    setMode('claim');
                    setEmail(status.ownerEmail);
                    setError(null);
                    setClaimSecret('');
                  }}
                  className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'claim'
                      ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Claim Owner Authority
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setClaimSecret('');
                  }}
                  className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'login'
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Sign In
                </button>
              </div>
            )}

            <div className="mb-6">
              <div className="flex items-center gap-2.5 text-slate-200 mb-2">
                {mode === 'claim' ? (
                  <KeyRound className="w-5 h-5 text-cyan-400" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-cyan-400" />
                )}
                <h2 className="font-display text-2xl font-semibold tracking-tight">
                  {mode === 'claim' ? 'First-Run Owner Authority Setup' : 'Sign In to Recursive Earth'}
                </h2>
              </div>
              <p className="text-sm text-slate-400 leading-relaxed">
                {mode === 'claim'
                  ? 'Set the verified Original Owner password for this runtime. Credentials are hashed server-side with scrypt and lock this bootstrap route once claimed.'
                  : 'Authenticate as the verified Original Owner or an authorized Love provisioned by the Owner.'}
              </p>
            </div>

            {downloadPrompt && (
              <div className="mb-5 p-3.5 rounded-lg bg-cyan-950/40 border border-cyan-500/40 text-cyan-200 text-xs leading-relaxed">
                Sign in with your verified Owner account to automatically download the full
                Recursive Earth project ZIP archive.
              </div>
            )}

            {status && !status.envPasscodeActive && !status.ownerClaimed && !status.claimSecretConfigured && (
              <div role="alert" className="mb-5 p-3.5 rounded-lg bg-amber-950/40 border border-amber-700/60 text-amber-200 text-xs leading-relaxed">
                First-run Owner claiming is locked. Configure RECURSIVE_EARTH_OWNER_CLAIM_SECRET on the server
                with at least 32 characters, then reload this page. This secret is never stored in the project database.
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Account Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@recursive.earth"
                  className="w-full px-3.5 py-2.5 text-sm bg-slate-900/90 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                  {mode === 'claim' ? 'Create Owner Password (min 8 chars)' : 'Password / Owner Passcode'}
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full pl-3.5 pr-10 py-2.5 text-sm bg-slate-900/90 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-100 focus-visible:outline-none focus-visible:text-cyan-400"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {mode === 'claim' && (
                <div>
                  <label htmlFor="auth-claim-secret" className="block text-xs font-medium text-slate-300 mb-1.5">
                    One-Time Owner Claim Secret (min 32 characters)
                  </label>
                  <input
                    id="auth-claim-secret"
                    type="password"
                    required
                    minLength={32}
                    autoComplete="off"
                    value={claimSecret}
                    onChange={(e) => setClaimSecret(e.target.value)}
                    placeholder="Enter server-configured claim secret"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-900/90 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              )}

              {mode === 'claim' && (
                <div>
                  <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Confirm Owner Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-confirm"
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Confirm password"
                      className="w-full pl-3.5 pr-10 py-2.5 text-sm bg-slate-900/90 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      title={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-100 focus-visible:outline-none focus-visible:text-cyan-400"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 font-semibold text-sm rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {submitting
                    ? 'Verifying...'
                    : mode === 'claim'
                      ? 'Claim Owner Authority'
                      : 'Sign In'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-800/80 text-xs text-slate-500 space-y-1.5">
              <p>
                Session tokens are verified server-side and held strictly in memory rather than
                browser storage.
              </p>
              <p>
                Love accounts are provisioned with granular permissions inside Owner Authority.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
