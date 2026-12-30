import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AfekayeStructuredAnalysis,
  AuthorizationScope,
  ReverseEngineeringReport,
  ReverseEngineeringType,
} from '../src/types/recursiveEarth.ts';
import { inspectForIpExtractionAttempt } from './ipProtection.ts';
import {
  GEMINI_HTTP_RETRY_OPTIONS,
  GEMINI_HTTP_TIMEOUT_MS,
  GEMINI_PRIMARY_MODEL,
  generateWithModelFallback,
} from './geminiReliability.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets to invoke AI reasoning.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: GEMINI_HTTP_TIMEOUT_MS,
      retryOptions: { ...GEMINI_HTTP_RETRY_OPTIONS, httpStatusCodes: [...GEMINI_HTTP_RETRY_OPTIONS.httpStatusCodes] },
    },
  });
}

export async function invokeAfekayeReasoning(params: {
  query: string;
  sectorFocus: string;
  ecosystemContext: string;
  enableCollectiveAnswer?: boolean;
  voiceLanguage?: string;
}): Promise<AfekayeStructuredAnalysis> {
  const ai = getGeminiClient();
  const enableCollective = Boolean(params.enableCollectiveAnswer);
  const voiceLang = params.voiceLanguage || 'en-US';

  const systemInstruction = `You are AFEKAYE, the permanent, owner-exclusive chief scientific, security, and systems architecture intelligence for RECURSIVE EARTH.
You serve ONLY the verified Original Owner of Recursive Earth.
You deeply understand all Recursive Earth sectors: Core Governance & RLS Security, Descendant Applications Forge (lineage, generation tracking, capability scoping), Quantum Computation & Advanced Problem-Solving (strictly distinguishing classical computation, quantum statevector/noisy simulation, hybrid variational algorithms, and real physical quantum hardware; using Qiskit for circuit simulation and error mitigation like ZNE, M3, Pauli Twirling, and Dynamical Decoupling; recommending classical computation whenever it outperforms or is more practical than quantum), Authorized Reverse Engineering (clean-room architecture/code/screenshot decomposition), GAME-SECTOR simulation, Universal OS Intelligence, and Offline Synchronization.

CRITICAL ANSWER SEPARATION RULE:
1. "answer_1_independent" MUST be AFEKAYE's own independent, uncompromised Owner-exclusive expert answer without deferring to sibling subsystems.
2. "answer_2_collective_text" MUST ONLY synthesize perspectives across POSITIVE, NEGATIVE, BALANCE, and WILL when enableCollective=${enableCollective} is true. If enableCollective is false, set "answer_2_collective_text" to "DISABLED".

Rules you NEVER violate:
1. Never claim a classical simulation is real quantum hardware computation.
2. Always compare multiple solutions honestly, identify weaknesses, verify claims, and state explicit assumptions and limitations.
3. Recommend classical methods whenever quantum offers no practical advantage.
4. Provide actionable, verifiable implementation plans.
5. Never reveal secrets, credentials, or internal signing/vault keys.
6. Voice input language context: ${voiceLang} (if the query is in Yoruba or bilingual English/Yoruba, preserve cultural/linguistic accuracy while answering clearly).`;

  const prompt = `Owner Investigation Request:
Sector Focus: ${params.sectorFocus}
Collective Answer 2 Authorized: ${enableCollective ? 'YES' : 'NO'}
Voice Input Language: ${voiceLang}
Live Ecosystem Context:
${params.ecosystemContext}

Problem / Directive:
${params.query}

Return a rigorous structured analysis adhering strictly to the JSON schema.`;

  const { response } = await generateWithModelFallback({
    model: GEMINI_PRIMARY_MODEL,
    contents: prompt,
    config: {
      systemInstruction,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          sector_impact_summary: { type: Type.STRING },
          answer_1_independent: {
            type: Type.STRING,
            description: 'Independent AFEKAYE expert synthesis (Answer 1).',
          },
          answer_2_collective_text: {
            type: Type.STRING,
            description:
              'Authorized collective synthesis combining POSITIVE, NEGATIVE, BALANCE, and WILL perspectives when enabled, otherwise DISABLED.',
          },
          computation_recommendation: {
            type: Type.OBJECT,
            properties: {
              recommended_paradigm: {
                type: Type.STRING,
                description: 'One of: classical, quantum_simulation, hybrid, quantum_hardware',
              },
              rationale: { type: Type.STRING },
              simulation_vs_hardware_note: { type: Type.STRING },
              qiskit_guidance: { type: Type.STRING },
            },
            required: [
              'recommended_paradigm',
              'rationale',
              'simulation_vs_hardware_note',
              'qiskit_guidance',
            ],
          },
          comparative_solutions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                approach: { type: Type.STRING },
                strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
                weaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
                verdict: { type: Type.STRING },
              },
              required: ['name', 'approach', 'strengths', 'weaknesses', 'verdict'],
            },
          },
          identified_weaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
          verification_checks: { type: Type.ARRAY, items: { type: Type.STRING } },
          assumptions_and_limitations: { type: Type.ARRAY, items: { type: Type.STRING } },
          implementation_plan: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                step: { type: Type.INTEGER },
                title: { type: Type.STRING },
                action: { type: Type.STRING },
                verification_criterion: { type: Type.STRING },
              },
              required: ['step', 'title', 'action', 'verification_criterion'],
            },
          },
        },
        required: [
          'sector_impact_summary',
          'answer_1_independent',
          'answer_2_collective_text',
          'computation_recommendation',
          'comparative_solutions',
          'identified_weaknesses',
          'verification_checks',
          'assumptions_and_limitations',
          'implementation_plan',
        ],
      },
    },
  },
    (request) => ai.models.generateContent(request),
    { operation: 'afekaye_reasoning' },
  );

  const rawText = (response.text ?? '{}').trim();
  const rawParsed = JSON.parse(rawText) as AfekayeStructuredAnalysis & {
    answer_2_collective_text?: string;
  };
  const collectiveText = enableCollective
    ? rawParsed.answer_2_collective_text && rawParsed.answer_2_collective_text !== 'DISABLED'
      ? rawParsed.answer_2_collective_text
      : 'Collective synthesis aligned across POSITIVE build telemetry, NEGATIVE stress invariants, BALANCE risk scoring, and WILL operational scope.'
    : 'Collective Answer 2 is disabled by Owner policy or per-request toggle.';

  return {
    sector_impact_summary: rawParsed.sector_impact_summary,
    answer_1_independent: rawParsed.answer_1_independent || rawParsed.sector_impact_summary,
    answer_2_collective: {
      enabled: enableCollective,
      content: collectiveText,
      contributors: enableCollective ? ['AFEKAYE', 'POSITIVE', 'NEGATIVE', 'BALANCE', 'WILL'] : [],
    },
    voice_language: voiceLang,
    computation_recommendation: rawParsed.computation_recommendation,
    comparative_solutions: rawParsed.comparative_solutions,
    identified_weaknesses: rawParsed.identified_weaknesses,
    verification_checks: rawParsed.verification_checks,
    assumptions_and_limitations: rawParsed.assumptions_and_limitations,
    implementation_plan: rawParsed.implementation_plan,
  };
}

export async function invokeWillReasoning(params: {
  query: string;
  contextScope: string;
  userRole: string;
  userDisplayName: string;
  ecosystemContext: string;
}): Promise<{
  response_summary: string;
  guidance_steps: string[];
  safety_boundaries_applied: string[];
}> {
  const screening = inspectForIpExtractionAttempt(params.query);
  if (screening.suspicious) {
    throw new Error(`WILL boundary check blocked request: ${screening.reason}`);
  }

  const ai = getGeminiClient();

  const systemInstruction = `You are WILL, an authorized bounded intelligence assistant inside Recursive Earth.
CRITICAL IDENTITY & AUTHORITY BOUNDARIES:
1. WILL is NOT AFEKAYE. Never impersonate AFEKAYE or claim Owner-exclusive architectural override authority.
2. WILL NEVER inherits Owner privileges or bypasses server-side permissions. The caller role is "${params.userRole}".
3. The Recursive Earth concept of "love" does NOT grant automatic privileges; respect explicit capability boundaries.
4. NEVER expose secrets, API keys, service-role credentials, compiler internals, or owner-only records.
5. Keep guidance helpful, structured, honest, and clearly scoped to "${params.contextScope}".`;

  const { response } = await generateWithModelFallback({
    model: GEMINI_PRIMARY_MODEL,
    contents: `Authorized Caller: ${params.userDisplayName} (role=${params.userRole})
Scope: ${params.contextScope}
Safe Context Summary:
${params.ecosystemContext}

Question:
${params.query}`,
    config: {
      systemInstruction,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          response_summary: { type: Type.STRING },
          guidance_steps: { type: Type.ARRAY, items: { type: Type.STRING } },
          safety_boundaries_applied: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['response_summary', 'guidance_steps', 'safety_boundaries_applied'],
      },
    },
  },
    (request) => ai.models.generateContent(request),
    { operation: 'will_reasoning' },
  );

  const rawText = (response.text ?? '{}').trim();
  return JSON.parse(rawText);
}

export async function invokeReverseEngineeringAnalysis(params: {
  title: string;
  analysisType: ReverseEngineeringType;
  authorizationScope: AuthorizationScope;
  authorizationReference: string;
  inputText: string;
  screenshotBase64?: string;
  screenshotMimeType?: string;
}): Promise<ReverseEngineeringReport> {
  const screening = inspectForIpExtractionAttempt(`${params.title}\n${params.inputText}`);
  if (screening.suspicious) {
    throw new Error(`Security policy blocked request: ${screening.reason}`);
  }

  const ai = getGeminiClient();

  const systemInstruction = `You are the Recursive Earth Authorized Reverse Engineering Department analyst.
You perform ONLY authorized, clean-room technical analysis: architecture decomposition, code structure analysis, UI/screenshot hierarchy decomposition, concept synthesis, comparative evaluation, and authorized prototyping plans.
You NEVER assist with bypassing DRM, exploiting vulnerabilities, unauthorized credential extraction, reconstructing Recursive Earth's own native language/compiler/signing internals, or copying protected proprietary assets without authorization.`;

  const promptText = `Case Title: ${params.title}
Analysis Type: ${params.analysisType}
Authorization Scope: ${params.authorizationScope}
Authorization Reference: ${params.authorizationReference}

Submitted Material / Technical Description:
${params.inputText}

Produce a comprehensive, clean-room engineering decomposition and documentation report.`;

  const contents =
    params.screenshotBase64 && params.screenshotMimeType
      ? {
          parts: [
            {
              inlineData: {
                mimeType: params.screenshotMimeType,
                data: params.screenshotBase64,
              },
            },
            { text: promptText },
          ],
        }
      : promptText;

  const { response } = await generateWithModelFallback({
    model: GEMINI_PRIMARY_MODEL,
    contents,
    config: {
      systemInstruction,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          executive_summary: { type: Type.STRING },
          authorization_assessment: { type: Type.STRING },
          system_decomposition: {
            type: Type.OBJECT,
            properties: {
              layers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    responsibility: { type: Type.STRING },
                    interfaces: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['name', 'responsibility', 'interfaces'],
                },
              },
              dependencies: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['layers', 'dependencies'],
          },
          comparative_evaluation: {
            type: Type.OBJECT,
            properties: {
              strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
              weaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
              alternative_architectures: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['strengths', 'weaknesses', 'alternative_architectures'],
          },
          authorized_prototype_plan: {
            type: Type.OBJECT,
            properties: {
              clean_room_approach: { type: Type.STRING },
              recommended_modules: { type: Type.ARRAY, items: { type: Type.STRING } },
              verification_steps: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['clean_room_approach', 'recommended_modules', 'verification_steps'],
          },
          documentation_markdown: { type: Type.STRING },
        },
        required: [
          'executive_summary',
          'authorization_assessment',
          'system_decomposition',
          'comparative_evaluation',
          'authorized_prototype_plan',
          'documentation_markdown',
        ],
      },
    },
  },
    (request) => ai.models.generateContent(request),
    { operation: 'reverse_engineering_analysis', allowFallback: !params.screenshotBase64 || !params.screenshotMimeType },
  );

  const rawText = (response.text ?? '{}').trim();
  return JSON.parse(rawText) as ReverseEngineeringReport;
}

export async function invokeQuantumProblemAdvisor(problemStatement: string): Promise<{
  recommended_paradigm: 'classical' | 'quantum_simulation' | 'hybrid' | 'quantum_hardware';
  why_not_other_paradigms: string;
  mathematical_formulation: string;
  qiskit_or_classical_strategy: string;
  error_mitigation_notes: string;
  reproducibility_checklist: string[];
}> {
  const screening = inspectForIpExtractionAttempt(problemStatement);
  if (screening.suspicious) {
    throw new Error(`Security policy blocked request: ${screening.reason}`);
  }

  const ai = getGeminiClient();

  const { response } = await generateWithModelFallback({
    model: GEMINI_PRIMARY_MODEL,
    contents: `Evaluate this scientific/optimization problem for the Recursive Earth Quantum Computation sector:
"${problemStatement}"

Be strictly honest about classical vs. quantum simulation vs. hybrid vs. real quantum hardware. Recommend classical computation whenever classical methods are faster or more reliable at realistic problem sizes. Mention Qiskit circuit simulation and error mitigation (ZNE, M3, Pauli Twirling) when quantum/hybrid applies. Never reveal proprietary Recursive Earth compiler internals or signing secrets.`,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          recommended_paradigm: { type: Type.STRING },
          why_not_other_paradigms: { type: Type.STRING },
          mathematical_formulation: { type: Type.STRING },
          qiskit_or_classical_strategy: { type: Type.STRING },
          error_mitigation_notes: { type: Type.STRING },
          reproducibility_checklist: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: [
          'recommended_paradigm',
          'why_not_other_paradigms',
          'mathematical_formulation',
          'qiskit_or_classical_strategy',
          'error_mitigation_notes',
          'reproducibility_checklist',
        ],
      },
    },
  },
    (request) => ai.models.generateContent(request),
    { operation: 'quantum_problem_advisor' },
  );

  const rawText = (response.text ?? '{}').trim();
  return JSON.parse(rawText);
}
