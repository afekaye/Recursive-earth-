import React, { useEffect, useRef, useState } from 'react';
import { Send, ShieldCheck, AlertCircle, CheckCircle2, Mic, MicOff, Layers } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useDurableDraft } from '../lib/useDurableDraft';
import type { AfekayeSession, PlatformPolicies } from '../types/recursiveEarth';

interface AfekayeViewProps {
  policies?: PlatformPolicies;
  draftScope?: string;
  onDirtyChange?: (dirty: boolean) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const AfekayeView: React.FC<AfekayeViewProps> = ({ policies, draftScope = 'owner', onDirtyChange }) => {
  const [sessions, setSessions] = useState<AfekayeSession[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const durable = useDurableDraft(`re:draft:${draftScope}:afekaye`, {
    query: '', sectorFocus: 'Cross-Sector Ecosystem',
    enableCollective: Boolean(policies?.allow_afekaye_collective_answer),
    voiceLang: 'en-US', customVoiceLang: '',
  });
  const { query, sectorFocus, enableCollective, voiceLang, customVoiceLang } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setQuery = (query: string | ((current: string) => string)) => durable.setValue((prev) => ({ ...prev, query: typeof query === 'function' ? query(prev.query) : query }));
  const setSectorFocus = (sectorFocus: string) => patchDraft({ sectorFocus });
  const setEnableCollective = (enableCollective: boolean) => patchDraft({ enableCollective });
  const setVoiceLang = (voiceLang: string) => patchDraft({ voiceLang });
  const setCustomVoiceLang = (customVoiceLang: string) => patchDraft({ customVoiceLang });
  const [isListening, setIsListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    if (!onDirtyChangeRef.current) return;
    onDirtyChangeRef.current(durable.status === 'saving' || durable.status === 'error' || Boolean(query.trim()));
  }, [query, durable.status]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  useEffect(() => {
    apiRequest<{ sessions: AfekayeSession[] }>('/api/afekaye/sessions')
      .then((res) => {
        setSessions(res.sessions);
        if (res.sessions[0]) setActiveId(res.sessions[0].id);
      })
      .catch((err) => {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load AFEKAYE sessions.');
      });
  }, []);

  const activeLanguageCode =
    voiceLang === 'custom' && customVoiceLang.trim() ? customVoiceLang.trim() : voiceLang;

  const togglePushToTalk = () => {
    setVoiceNotice(null);
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstanceLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstanceLike;
    };
    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) {
      setVoiceNotice(
        `Browser SpeechRecognition is unavailable in this environment. Type directly or enter ${activeLanguageCode} text.`
      );
      return;
    }

    try {
      const rec = new SpeechCtor();
      rec.lang = activeLanguageCode;
      rec.continuous = false; // Continuous listening OFF by default (Push-to-Talk only)
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
        if (transcript) {
          setQuery((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
        }
      };
      rec.onerror = (ev) => {
        setVoiceNotice(`Voice capture ended (${ev.error || 'microphone_permission_required'}).`);
        setIsListening(false);
      };
      rec.onend = () => {
        setIsListening(false);
      };
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
    } catch {
      setVoiceNotice('Unable to start microphone push-to-talk.');
      setIsListening(false);
    }
  };

  const handleInvestigate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ session: AfekayeSession }>('/api/afekaye/investigate', {
        method: 'POST',
        body: {
          query,
          sector_focus: sectorFocus,
          enable_collective_answer:
            Boolean(policies?.allow_afekaye_collective_answer ?? true) && enableCollective,
          voice_language: activeLanguageCode,
        },
      });
      setSessions((prev) => [res.session, ...prev]);
      setActiveId(res.session.id);
      setQuery('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AFEKAYE investigation failed.');
    } finally {
      setLoading(false);
    }
  };

  const active = sessions.find((s) => s.id === activeId) || sessions[0] || null;

  return (
    <div className="space-y-6">
      {/* Owner-Exclusive Identity Header */}
      <section className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
        <div className="md:col-span-2 flex justify-center">
          <div className="w-24 h-24 rounded-xl overflow-hidden border border-slate-700 bg-slate-950">
            <img
              src="/src/assets/images/afekaye_monolith_emblem_1795870515323.jpg"
              alt="AFEKAYE Owner-Exclusive Instrument Core"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
        <div className="md:col-span-10 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-amber-300 font-mono">
            <ShieldCheck className="w-4 h-4" />
            <span>AFEKAYE · Owner-Exclusive Intelligence · Server-Verified Owner Only</span>
          </div>
          <h1 className="font-display text-2xl font-bold text-slate-50">
            Cross-Sector Deep Reasoning &amp; Verification Console
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            AFEKAYE investigates complex architecture, governance, classical/quantum computation,
            and descendant evolution challenges—comparing multiple solutions, surfacing weaknesses,
            verifying Qiskit vs. classical suitability, and stating assumptions transparently.
          </p>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Query Composer with Push-to-Talk & Collective Toggle */}
      <form
        onSubmit={handleInvestigate}
        className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="md:col-span-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="block text-xs font-medium text-slate-300">
                Directive or Problem Statement for AFEKAYE
              </label>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="Push-to-Talk language"
                  value={voiceLang}
                  onChange={(e) => setVoiceLang(e.target.value)}
                  className="px-2.5 py-1 bg-slate-900 border border-slate-700 rounded-lg text-slate-200 font-mono"
                >
                  <option value="en-US">English (en-US)</option>
                  <option value="yo-NG">Yoruba (yo-NG)</option>
                  <option value="custom">Custom BCP-47…</option>
                </select>
                {voiceLang === 'custom' && (
                  <input
                    type="text"
                    value={customVoiceLang}
                    onChange={(e) => setCustomVoiceLang(e.target.value)}
                    placeholder="e.g. fr-FR, ig-NG, ha-NG"
                    className="w-36 px-2.5 py-1 bg-slate-900 border border-slate-700 rounded-lg text-slate-200 font-mono"
                  />
                )}
                <button
                  type="button"
                  onClick={togglePushToTalk}
                  className={`px-3 py-1 rounded-lg border font-medium flex items-center gap-1.5 transition-colors ${
                    isListening
                      ? 'bg-rose-500/20 border-rose-500 text-rose-200'
                      : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-cyan-300'
                  }`}
                >
                  {isListening ? (
                    <>
                      <MicOff className="w-3.5 h-3.5" />
                      <span>Stop PTT</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      <span>Push-to-Talk</span>
                    </>
                  )}
                </button>
              </div>
            </div>
            <textarea
              rows={3}
              required
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g., Evaluate whether our next Descendant optimization solver should use classical MILP or Qiskit QAOA with ZNE error mitigation, and identify security risks across offline sync."
              className="w-full px-3.5 py-2.5 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
            {voiceNotice && (
              <p className="text-[11px] font-mono text-amber-300">{voiceNotice}</p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableCollective}
                  disabled={policies?.allow_afekaye_collective_answer === false}
                  onChange={(e) => setEnableCollective(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 text-cyan-500"
                />
                <span>
                  Include Answer 2 (Authorized Collective Synthesis across POSITIVE · NEGATIVE · BALANCE · WILL)
                </span>
              </label>
              <span className="font-mono text-[11px] text-slate-500">
                Continuous Listening: OFF (Manual PTT)
              </span>
            </div>
          </div>
          <div className="flex flex-col justify-between gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Sector Focus
              </label>
              <select
                value={sectorFocus}
                onChange={(e) => setSectorFocus(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
              >
                <option value="Cross-Sector Ecosystem">Cross-Sector Ecosystem</option>
                <option value="Core Governance & RLS">Core Governance &amp; RLS</option>
                <option value="Descendant Forge">Descendant Forge</option>
                <option value="Quantum Computation">Quantum Computation</option>
                <option value="Reverse Engineering Dept">Reverse Engineering Dept</option>
                <option value="GAME-SECTOR">GAME-SECTOR</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg flex items-center justify-center gap-2"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{loading ? 'Reasoning...' : 'Investigate'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Investigation History + Structured Output */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-[#0D111A] border border-slate-800 rounded-xl divide-y divide-slate-800/80">
          <div className="px-5 py-4 text-xs font-semibold text-slate-300 uppercase tracking-wider">
            Owner Investigation Archive ({sessions.length})
          </div>
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setActiveId(s.id)}
              className={`w-full text-left p-4 transition-colors block ${
                active?.id === s.id ? 'bg-slate-900/90' : 'hover:bg-slate-900/40'
              }`}
            >
              <div className="text-xs font-mono text-amber-300 mb-1">{s.sector_focus}</div>
              <p className="text-xs text-slate-200 line-clamp-2">{s.query}</p>
              <p className="text-xs font-mono text-slate-500 mt-1.5 tabular-nums">
                {new Date(s.created_at).toLocaleString()}
              </p>
            </button>
          ))}
          {sessions.length === 0 && (
            <p className="p-5 text-xs text-slate-500">
              No AFEKAYE investigations recorded yet. Submit a directive above.
            </p>
          )}
        </div>

        {active ? (
          <div className="lg:col-span-8 bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-6">
            <div className="border-b border-slate-800 pb-4">
              <div className="text-xs font-mono text-amber-300 mb-1">
                {active.sector_focus} · {active.voice_language || 'en-US'} ·{' '}
                {new Date(active.created_at).toLocaleString()}
              </div>
              <h2 className="font-display text-lg font-bold text-slate-50">{active.query}</h2>
              <p className="text-sm text-slate-300 mt-2 leading-relaxed">
                {active.structured_analysis.sector_impact_summary}
              </p>
            </div>

            {/* Separated Answer 1 (Independent) vs Answer 2 (Authorized Collective) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-amber-950/20 border border-amber-500/35 space-y-2">
                <div className="font-mono font-semibold text-amber-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Answer 1 — Independent AFEKAYE Answer</span>
                </div>
                <p className="text-slate-200 leading-relaxed">
                  {active.structured_analysis.answer_1_independent ||
                    active.structured_analysis.sector_impact_summary}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-cyan-950/20 border border-cyan-500/35 space-y-2">
                <div className="font-mono font-semibold text-cyan-300 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5" />
                    <span>Answer 2 — Collective Ecosystem Synthesis</span>
                  </span>
                  <span className="text-[11px]">
                    {active.structured_analysis.answer_2_collective?.enabled ? 'AUTHORIZED' : 'DISABLED'}
                  </span>
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {active.structured_analysis.answer_2_collective?.content ||
                    'Collective Answer 2 is disabled for this session.'}
                </p>
                {active.structured_analysis.answer_2_collective?.contributors?.length ? (
                  <p className="text-[11px] font-mono text-cyan-400">
                    Sources: {active.structured_analysis.answer_2_collective.contributors.join(' · ')}
                  </p>
                ) : null}
              </div>
            </div>

            {/* Classical vs Quantum Recommendation */}
            <div className="p-4 rounded-lg bg-slate-900/60 border border-slate-800 space-y-2 text-xs">
              <div className="font-mono text-cyan-400 uppercase font-semibold">
                Computation Assessment:{' '}
                {active.structured_analysis.computation_recommendation.recommended_paradigm}
              </div>
              <p className="text-slate-300 leading-relaxed">
                {active.structured_analysis.computation_recommendation.rationale}
              </p>
              <p className="text-slate-400">
                <strong className="text-slate-200">Simulation vs. Hardware Boundary:</strong>{' '}
                {active.structured_analysis.computation_recommendation.simulation_vs_hardware_note}
              </p>
              <p className="text-slate-400 font-mono">
                Qiskit / Mitigation Guidance:{' '}
                {active.structured_analysis.computation_recommendation.qiskit_guidance}
              </p>
            </div>

            {/* Comparative Solutions */}
            <div>
              <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">
                Comparative Solution Matrix
              </h3>
              <div className="space-y-3">
                {active.structured_analysis.comparative_solutions.map((sol, idx) => (
                  <div key={idx} className="p-4 rounded-lg bg-slate-900/50 border border-slate-800 text-xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-semibold text-slate-100">
                        {sol.name}
                      </span>
                      <span className="font-mono text-cyan-400">{sol.verdict}</span>
                    </div>
                    <p className="text-slate-300">{sol.approach}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <span className="text-emerald-400 font-medium">Strengths:</span>
                        <ul className="list-disc pl-4 text-slate-400 mt-1 space-y-0.5">
                          {sol.strengths.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <span className="text-amber-400 font-medium">Weaknesses:</span>
                        <ul className="list-disc pl-4 text-slate-400 mt-1 space-y-0.5">
                          {sol.weaknesses.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Weaknesses, Verification, Assumptions */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-4 rounded-lg bg-slate-900/40 border border-slate-800">
                <h4 className="font-semibold text-rose-400 mb-2">Identified Weaknesses</h4>
                <ul className="list-disc pl-4 text-slate-300 space-y-1">
                  {active.structured_analysis.identified_weaknesses.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
              <div className="p-4 rounded-lg bg-slate-900/40 border border-slate-800">
                <h4 className="font-semibold text-emerald-400 mb-2">Verification Checks</h4>
                <ul className="list-disc pl-4 text-slate-300 space-y-1">
                  {active.structured_analysis.verification_checks.map((v, i) => (
                    <li key={i}>{v}</li>
                  ))}
                </ul>
              </div>
              <div className="p-4 rounded-lg bg-slate-900/40 border border-slate-800">
                <h4 className="font-semibold text-amber-300 mb-2">Assumptions &amp; Limits</h4>
                <ul className="list-disc pl-4 text-slate-300 space-y-1">
                  {active.structured_analysis.assumptions_and_limitations.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Implementation Plan */}
            <div className="pt-2 border-t border-slate-800">
              <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">
                Practical Implementation Plan
              </h3>
              <div className="space-y-2.5 text-xs">
                {active.structured_analysis.implementation_plan.map((step) => (
                  <div
                    key={step.step}
                    className="p-3.5 rounded-lg bg-slate-900/50 border border-slate-800 flex items-start gap-3"
                  >
                    <span className="font-mono font-bold text-cyan-400 shrink-0">
                      0{step.step}.
                    </span>
                    <div className="space-y-1">
                      <p className="font-semibold text-slate-100">{step.title}</p>
                      <p className="text-slate-300">{step.action}</p>
                      <p className="text-emerald-400 font-mono flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Verify: {step.verification_criterion}</span>
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="lg:col-span-8 bg-[#0D111A] border border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
            Submit a directive to begin an Owner-exclusive AFEKAYE investigation.
          </div>
        )}
      </div>
    </div>
  );
};
