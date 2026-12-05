import React, { useEffect, useRef, useState } from 'react';
import { Microscope, ShieldCheck, Upload, AlertTriangle, FileText } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useDurableDraft } from '../lib/useDurableDraft';
import type {
  AuthorizationScope,
  DescendantApp,
  EcosystemUser,
  PrimaryEcosystemId,
  ReverseEngineeringCase,
  ReverseEngineeringType,
} from '../types/recursiveEarth';

interface ReverseEngineeringViewProps {
  user: EcosystemUser;
  cases: ReverseEngineeringCase[];
  descendants: DescendantApp[];
  ecosystemFace?: PrimaryEcosystemId;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

export const ReverseEngineeringView: React.FC<ReverseEngineeringViewProps> = ({
  user,
  cases,
  descendants,
  ecosystemFace = 'positive',
  onRefresh,
  onDirtyChange,
}) => {
  const hasClearance = user.role === 'owner' || user.permissions.can_use_reverse_engineering;
  const [selectedId, setSelectedId] = useState<string>(cases[0]?.id || '');

  const durable = useDurableDraft(`re:draft:${user.id}:reverse-engineering:${ecosystemFace}`, {
    title: '', analysisType: 'architecture' as ReverseEngineeringType,
    authScope: 'self_owned' as AuthorizationScope, authReference: '',
    targetDescendantId: '', inputText: '',
  });
  const { title, analysisType, authScope, authReference, targetDescendantId, inputText } = durable.value;
  const patchDraft = (patch: Partial<typeof durable.value>) => durable.setValue((prev) => ({ ...prev, ...patch }));
  const setTitle = (title: string) => patchDraft({ title });
  const setAnalysisType = (analysisType: ReverseEngineeringType) => patchDraft({ analysisType });
  const setAuthScope = (authScope: AuthorizationScope) => patchDraft({ authScope });
  const setAuthReference = (authReference: string) => patchDraft({ authReference });
  const setTargetDescendantId = (targetDescendantId: string) => patchDraft({ targetDescendantId });
  const setInputText = (inputText: string) => patchDraft({ inputText });
  const [screenshotBase64, setScreenshotBase64] = useState<string | null>(null);
  const [screenshotMime, setScreenshotMime] = useState<string | null>(null);
  const [screenshotName, setScreenshotName] = useState<string | null>(null);
  const [attested, setAttested] = useState(false);

  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedCase = cases.find((c) => c.id === selectedId) || cases[0] || null;

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    if (!onDirtyChangeRef.current) return;
    const dirty = durable.status === 'saving' || durable.status === 'error' || Boolean(title.trim() || authReference.trim() || inputText.trim() || screenshotBase64);
    onDirtyChangeRef.current(dirty);
  }, [title, authReference, inputText, screenshotBase64, durable.status]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Only PNG, JPEG, or WebP screenshots are accepted for visual decomposition.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      if (commaIdx > -1) {
        setScreenshotBase64(result.slice(commaIdx + 1));
        setScreenshotMime(file.type);
        setScreenshotName(file.name);
        setErrorMsg(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!attested) {
      setErrorMsg('You must confirm explicit authorization for this target system before analysis.');
      return;
    }
    setRunning(true);
    try {
      const res = await apiRequest<{ case: ReverseEngineeringCase }>(
        '/api/reverse-engineering/analyze',
        {
          method: 'POST',
          body: {
            ecosystem_face: ecosystemFace,
            title,
            analysis_type: analysisType,
            authorization_scope: authScope,
            authorization_reference: authReference,
            target_descendant_id: targetDescendantId || null,
            input_text: inputText,
            screenshot_base64: screenshotBase64,
            screenshot_mime_type: screenshotMime,
          },
        }
      );
      await onRefresh();
      setSelectedId(res.case.id);
      setTitle('');
      setAuthReference('');
      setInputText('');
      setScreenshotBase64(null);
      setScreenshotMime(null);
      setScreenshotName(null);
      setAttested(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reverse Engineering analysis failed.');
    } finally {
      setRunning(false);
    }
  };

  if (!hasClearance) {
    return (
      <div className="bg-[#0D111A] border border-slate-800 rounded-xl p-10 max-w-2xl">
        <div className="flex items-center gap-2.5 text-amber-400 mb-3">
          <AlertTriangle className="w-5 h-5" />
          <h1 className="font-display text-xl font-bold text-slate-100">
            Reverse Engineering Department — Clearance Required
          </h1>
        </div>
        <p className="text-sm text-slate-400 leading-relaxed">
          Access to architecture decomposition, code analysis, screenshot inspection, and clean-room
          prototyping is enforced server-side. Request Reverse Engineering clearance from the
          verified Original Owner.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-50">
          Authorized Reverse Engineering Department
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Clean-room architecture analysis, code decomposition, multimodal screenshot inspection,
          comparative evaluation, and authorized prototyping.
        </p>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-lg bg-rose-950/50 border border-rose-800/70 text-rose-200 text-xs flex items-start gap-2.5"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Analysis Intake Form */}
      <form
        onSubmit={handleSubmit}
        className="bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-5"
      >
        <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2">
            <Microscope className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              New Authorized Decomposition Case
            </h2>
          </div>
          <span className="text-xs text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Authorized-Only Compliance</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Case Title</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Telemetry Sync Protocol Audit"
              className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Analysis Mode</label>
            <select
              value={analysisType}
              onChange={(e) => setAnalysisType(e.target.value as ReverseEngineeringType)}
              className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="architecture">Architecture Decomposition</option>
              <option value="code">Code &amp; Dependency Analysis</option>
              <option value="screenshot">Screenshot / UI Analysis</option>
              <option value="concept">Concept &amp; Domain Analysis</option>
              <option value="comparative">Comparative Evaluation</option>
              <option value="prototyping">Authorized Clean-Room Prototyping</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Authorization Scope
            </label>
            <select
              value={authScope}
              onChange={(e) => setAuthScope(e.target.value as AuthorizationScope)}
              className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="self_owned">Self-Owned Asset</option>
              <option value="owner_authorized_internal">Owner-Authorized Internal Descendant</option>
              <option value="licensed_partner">Licensed Partner Agreement</option>
              <option value="open_source_audited">Permissive Open-Source License</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Authorization Reference / Ticket ID
            </label>
            <input
              type="text"
              required
              value={authReference}
              onChange={(e) => setAuthReference(e.target.value)}
              placeholder="e.g., OWNER-AUTH-2026-09 or MIT-LICENSE"
              className="w-full px-3 py-2 text-sm font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Target Descendant (Optional)
            </label>
            <select
              value={targetDescendantId}
              onChange={(e) => setTargetDescendantId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
            >
              <option value="">External Authorized System / Concept</option>
              {descendants.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.permissions.allow_reverse_engineering ? 'RE Permitted' : 'RE Locked'})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Screenshot Upload (Optional Multimodal)
            </label>
            <label className="flex items-center justify-center gap-2 px-3 py-2 text-xs bg-slate-900 border border-dashed border-slate-700 rounded-lg text-slate-300 hover:border-cyan-500 cursor-pointer">
              <Upload className="w-3.5 h-3.5 text-cyan-400" />
              <span className="truncate">{screenshotName || 'Attach UI / Diagram PNG/JPG'}</span>
              <input type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
            </label>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1.5">
            Source Material (Code Snippet, Architecture Notes, or Concept Specification)
          </label>
          <textarea
            rows={4}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="Paste authorized source module, API contract, or architectural summary for decomposition..."
            className="w-full px-3.5 py-2.5 text-sm font-mono bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
          <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={attested}
              onChange={(e) => setAttested(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 text-cyan-500"
            />
            <span>
              I attest this system or artifact is strictly within authorized permissions and will not
              be copied or redistributed outside policy.
            </span>
          </label>

          <button
            type="submit"
            disabled={running}
            className="px-5 py-2.5 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg whitespace-nowrap shrink-0"
          >
            {running ? 'Decomposing...' : 'Run Authorized Analysis'}
          </button>
        </div>
      </form>

      {/* Case List + Detailed Report */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-[#0D111A] border border-slate-800 rounded-xl divide-y divide-slate-800/80">
          <div className="px-5 py-4 flex items-center gap-2">
            <FileText className="w-4 h-4 text-cyan-400" />
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Documented Cases ({cases.length})
            </h2>
          </div>
          {cases.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelectedId(c.id)}
              className={`w-full text-left p-4 transition-colors block ${
                selectedCase?.id === c.id ? 'bg-slate-900/90' : 'hover:bg-slate-900/40'
              }`}
            >
              <div className="text-xs font-mono text-cyan-400 mb-1">
                {c.analysis_type} · {c.authorization_scope}
              </div>
              <p className="font-display text-sm font-semibold text-slate-100">{c.title}</p>
              <p className="text-xs text-slate-500 mt-1 font-mono">Ref: {c.authorization_reference}</p>
            </button>
          ))}
        </div>

        {selectedCase ? (
          <div className="lg:col-span-8 bg-[#0D111A] border border-slate-800 rounded-xl p-6 space-y-6">
            <div className="border-b border-slate-800 pb-4">
              <div className="text-xs font-mono text-cyan-400 mb-1">
                {selectedCase.analysis_type} · Ref {selectedCase.authorization_reference} ·{' '}
                {selectedCase.owner_verified ? 'Owner Verified' : 'Authorized Clearance'}
              </div>
              <h2 className="font-display text-xl font-bold text-slate-50">{selectedCase.title}</h2>
              <p className="text-sm text-slate-300 mt-2 leading-relaxed">
                {selectedCase.decomposition_report.executive_summary}
              </p>
            </div>

            <div className="text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg p-3.5">
              {selectedCase.decomposition_report.authorization_assessment}
            </div>

            {/* Layers */}
            <div>
              <h3 className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-3">
                System Decomposition Layers
              </h3>
              <div className="space-y-3">
                {selectedCase.decomposition_report.system_decomposition.layers.map((layer, idx) => (
                  <div key={idx} className="p-4 bg-slate-900/60 border border-slate-800 rounded-lg">
                    <p className="text-sm font-semibold text-slate-100">{layer.name}</p>
                    <p className="text-xs text-slate-400 mt-1">{layer.responsibility}</p>
                    <p className="text-xs font-mono text-cyan-400 mt-2">
                      Interfaces: {layer.interfaces.join(', ')}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Comparative Evaluation */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 bg-slate-900/50 border border-slate-800 rounded-lg">
                <h4 className="font-semibold text-emerald-400 mb-2">Identified Strengths</h4>
                <ul className="list-disc pl-4 space-y-1 text-slate-300">
                  {selectedCase.decomposition_report.comparative_evaluation.strengths.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
              <div className="p-4 bg-slate-900/50 border border-slate-800 rounded-lg">
                <h4 className="font-semibold text-amber-400 mb-2">Weaknesses &amp; Trade-offs</h4>
                <ul className="list-disc pl-4 space-y-1 text-slate-300">
                  {selectedCase.decomposition_report.comparative_evaluation.weaknesses.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Authorized Prototype Plan */}
            <div className="pt-2 border-t border-slate-800 space-y-2 text-xs">
              <h3 className="font-medium text-slate-400 uppercase tracking-wider">
                Authorized Clean-Room Prototype Plan
              </h3>
              <p className="text-slate-300 leading-relaxed">
                {selectedCase.decomposition_report.authorized_prototype_plan.clean_room_approach}
              </p>
              <p className="font-mono text-cyan-400">
                Modules:{' '}
                {selectedCase.decomposition_report.authorized_prototype_plan.recommended_modules.join(
                  ' · '
                )}
              </p>
            </div>
          </div>
        ) : (
          <div className="lg:col-span-8 bg-[#0D111A] border border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
            Select or submit an authorized Reverse Engineering case to inspect its decomposition.
          </div>
        )}
      </div>
    </div>
  );
};
