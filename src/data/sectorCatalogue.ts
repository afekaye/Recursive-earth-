export type SectorCatalogueLifecycle =
  | 'persisted_sector'
  | 'runtime_capability'
  | 'approved_planned'
  | 'discovery_domain';

export interface SectorCatalogueEntry {
  id: string;
  name: string;
  description: string;
  group: 'Core ecosystem' | 'Medical & life sciences' | 'Global domains' | 'Business & economy';
  lifecycle: SectorCatalogueLifecycle;
  persistedCode?: string;
  desktopAppId?: string;
}

export const SECTOR_CATALOGUE: readonly SectorCatalogueEntry[] = [
  { id: 'core-governance', name: 'Core Platform & Governance', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'CORE-GOVERNANCE', desktopAppId: 'app:owner_authority', description: 'Foundational identity, server-enforced authorization, offline reconciliation and Owner authority controls.' },
  { id: 'descendant-forge', name: 'Descendant Applications Forge', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'DESCENDANT-FORGE', desktopAppId: 'app:descendants', description: 'Generates governed descendant applications with verifiable identity, lineage, generation and capability boundaries.' },
  { id: 'quantum-solver', name: 'Quantum Computation & Problem-Solving', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'QUANTUM-SOLVER', desktopAppId: 'app:quantum', description: 'Classical solvers, statevector quantum simulations, hybrid experiments and Owner-gated physical hardware.' },
  { id: 'reverse-eng-dept', name: 'Authorized Reverse Engineering', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'REVERSE-ENG-DEPT', desktopAppId: 'app:reverse_engineering', description: 'Authorized clean-room architecture decomposition, code analysis and comparative evaluation.' },
  { id: 'game-sector', name: 'Interactive Game & Simulation Sector', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'GAME-SECTOR', desktopAppId: 'app:game_sector', description: 'Contained simulations, provenance-tracked game modules, sessions and Owner governance.' },
  { id: 'recoin-sector', name: 'Universal RECOIN, LOVE & ULVEES Economy', group: 'Business & economy', lifecycle: 'persisted_sector', persistedCode: 'RECOIN-SECTOR', desktopAppId: 'app:recoin_economy', description: 'Ecosystem wallets, ledger, contribution valuation, exchange and Owner economic controls.' },
  { id: 'atomic-earth', name: 'Atomic Earth, Scale Layer & Digital Twins', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'ATOMIC-EARTH', desktopAppId: 'app:atomic_earth', description: 'Atomic-to-planetary modeling, machine CAD/BOM workflows and simulated digital twins.' },
  { id: 'neg-core', name: 'NEGATIVE Adversarial & Failure Lab', group: 'Core ecosystem', lifecycle: 'persisted_sector', persistedCode: 'NEG-CORE', desktopAppId: 'app:neg_overview', description: 'Defensive fault testing, adversarial stress, deconstruction and recovery validation in authorized containment.' },

  { id: 'social-hub', name: 'Social Intelligence & Connectivity Hub', group: 'Core ecosystem', lifecycle: 'runtime_capability', desktopAppId: 'app:social_hub', description: 'Internal community intelligence and separately governed external connectivity.' },
  { id: 'universal-os', name: 'Universal OS Intelligence', group: 'Core ecosystem', lifecycle: 'runtime_capability', desktopAppId: 'app:os_intelligence', description: 'Authorized, non-destructive interoperability across desktop, mobile, cloud, embedded, virtualized and hardware environments.' },
  { id: 'afekaye', name: 'AFEKAYE Intelligence', group: 'Core ecosystem', lifecycle: 'runtime_capability', desktopAppId: 'app:afekaye', description: 'Owner-exclusive cross-sector intelligence and analysis.' },
  { id: 'will', name: 'WILL Intelligence', group: 'Core ecosystem', lifecycle: 'runtime_capability', desktopAppId: 'app:will', description: 'Personal and collective intelligence with Novice, Amateur and Professional modes.' },
  { id: 'sponsorship', name: 'Sponsorship & Launch Governance', group: 'Business & economy', lifecycle: 'runtime_capability', desktopAppId: 'app:sponsorship', description: 'Governed launch and sponsorship records; external contact and commercialization remain Owner-authorized.' },

  { id: 'medical', name: 'Medical Sector', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'The umbrella medical and life-sciences domain for evidence-led research, clinical governance, professional validation and coordinated specialist capabilities.' },
  { id: 'medical-healthcare', name: 'Medical & Healthcare Sector', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'Healthcare delivery, patient rights, continuity, referral pathways and care coordination within the wider Medical Sector; not a competing medical identity or database.' },
  { id: 'hospital', name: 'Hospital Sector / Flagship Hospital', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'A full hospital architecture spanning emergency, ICU, surgery, maternity, paediatrics, specialties, diagnostics, pharmacy, rehabilitation, patient rights and care coordination.' },
  { id: 'medical-workforce', name: 'Universal Medical Workforce & Specialist Care Network', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'Specialist and subspecialist coverage planning for common, rare, complex and unusual conditions without implying unavailable staff or expertise.' },
  { id: 'pharmaceutical', name: 'Pharmaceutical Sector', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'Worldwide medicine discovery, research, development, quality, safety, supply coordination, traceability and pharmacovigilance.' },
  { id: 'organic-medicine', name: 'Organic Medicine & Natural Solutions Sector', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'Worldwide evidence-led research into natural products, organic medicine, local ingredients and traditional knowledge; natural origin is not proof of safety.' },
  { id: 'medical-translation', name: 'Global Scientific & Medical Translation Unit', group: 'Medical & life sciences', lifecycle: 'approved_planned', description: 'Specialist multilingual scientific terminology and clinical communication with human review for high-consequence translations.' },

  { id: 'education', name: 'Education Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Learning, teaching, curriculum, skills, assessment and educational technology.' },
  { id: 'commerce', name: 'Commerce Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Commercial exchange, trade and business-to-business and consumer workflows.' },
  { id: 'banking', name: 'Banking Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Banking-domain systems and integrations, distinct from RECOIN and broader Finance.' },
  { id: 'agriculture', name: 'Agriculture Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Agricultural systems, production, inputs, food systems, technology and innovation.' },
  { id: 'health-fitness', name: 'Health & Fitness Sector', group: 'Medical & life sciences', lifecycle: 'discovery_domain', description: 'Wellness, fitness, activity and preventive-health discovery, complementary to Medical.' },
  { id: 'productivity', name: 'Productivity Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Personal, team and organizational productivity tools and workflows.' },
  { id: 'business-enterprise', name: 'Business & Enterprise Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Enterprise operations, business formation, management, productivity and sustainability.' },
  { id: 'creative', name: 'Creative Industries & Entertainment Sector', group: 'Global domains', lifecycle: 'approved_planned', description: 'Creative production, media, arts, entertainment, licensed currency artwork competitions, advertising and video ambassadorship programmes, and creator earnings governance.' },
  { id: 'hopedalot-creative-awards', name: 'HOPEDALOT CREATIVE, AMBASSADORSHIP & AWARDS CENTRE', group: 'Business & economy', lifecycle: 'approved_planned', description: 'Owner-governed currency artwork competitions, monthly advertiser and video ambassador competitions, annual Farmers of the Year awards, and separately accounted participant earnings linked to RECOIN.' },
  { id: 'transport', name: 'Transport Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Mobility, transport systems, fleets and movement technologies.' },
  { id: 'travel', name: 'Travel Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Travel planning, tourism, services and travel technologies, coordinated with Transport.' },
  { id: 'security', name: 'Security Sector', group: 'Core ecosystem', lifecycle: 'discovery_domain', description: 'Defensive digital, physical, organizational and ecosystem security.' },
  { id: 'ai-intelligence', name: 'AI Intelligence Sector', group: 'Core ecosystem', lifecycle: 'discovery_domain', description: 'AI systems, agents, model and tool intelligence, evaluation and responsible orchestration.' },
  { id: 'identity', name: 'Identity Sector', group: 'Core ecosystem', lifecycle: 'discovery_domain', description: 'Identity, authentication, verification, credentials and identity lifecycle.' },
  { id: 'communications', name: 'Communications Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Communication infrastructure, messaging, protocols and communication services.' },
  { id: 'social-networking', name: 'Social Networking Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Social network systems and discovery, distinct from the Social Intelligence & Connectivity Hub.' },
  { id: 'hardware', name: 'Hardware Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Devices, components, embedded systems, computing hardware and hardware innovation.' },
  { id: 'environmental-tech', name: 'Environmental Technology Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Environmental monitoring, sustainability technologies, remediation and innovation.' },
  { id: 'manufacturing', name: 'Manufacturing Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Production systems, industrial technologies, materials and process intelligence.' },
  { id: 'real-estate', name: 'Real Estate Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Property, land and building systems, real-estate services and related technologies.' },
  { id: 'marketplace', name: 'Marketplace Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Discovery and exchange of products, services and ecosystem offerings, distinct from Commerce.' },
  { id: 'logistics', name: 'Logistics Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Supply chains, warehousing, fulfilment, distribution and logistics technology.' },
  { id: 'research', name: 'Research Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Research methods, evidence, reproducibility and research systems; shared tools do not remove sector-level responsibility.' },
  { id: 'analytics', name: 'Analytics Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Data analysis, metrics, forecasting and decision support with provenance and access controls.' },
  { id: 'employment', name: 'Employment & Workforce Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Jobs, skills, recruitment, workforce development and employment systems.' },
  { id: 'emergency-coordination', name: 'Emergency Coordination Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'Emergency preparedness, response coordination and recovery across relevant sectors.' },
  { id: 'translation', name: 'Translation & Language Services Sector', group: 'Global domains', lifecycle: 'discovery_domain', description: 'General multilingual translation and language technology, distinct from specialist medical translation.' },
  { id: 'finance', name: 'Finance Sector', group: 'Business & economy', lifecycle: 'discovery_domain', description: 'Broad financial systems and intelligence, distinct from Banking and the RECOIN runtime.' },

  { id: 'global-business-intelligence', name: 'Global Business Intelligence & Ecosystem Engine', group: 'Business & economy', lifecycle: 'approved_planned', description: 'Cross-business intelligence, opportunity discovery, performance and sustainability intelligence, and ecosystem-wide business insight.' },
  { id: 'business-sustainability', name: 'Business Ecosystem & Sustainability Sector', group: 'Business & economy', lifecycle: 'approved_planned', description: 'Generated business cycles, consolidated ecosystem profit/loss, separately monitored liquidity, self-management intelligence and quantum-assisted experiments.' },

  { id: 'architecture-coordination', name: 'Universal Architecture & Systems Coordination Office', group: 'Core ecosystem', lifecycle: 'approved_planned', description: 'Function-first capability registry, system inventory, dependency and impact mapping, duplication controls, and review of justified redundancy and specialist alternatives.' },
  { id: 'data-governance-interoperability', name: 'Universal Data Governance & Interoperability Authority', group: 'Core ecosystem', lifecycle: 'approved_planned', description: 'Authoritative sources, stable identifiers, provenance, versioning, reconciliation, data quality, retention and interoperable data contracts.' },
  { id: 'owner-command-centre', name: 'Owner Command & Oversight Centre', group: 'Core ecosystem', lifecycle: 'approved_planned', description: 'A consolidated Owner oversight surface for ecosystem status, decisions and evidence; it does not replace server-side authority or existing sector controls.' },
  { id: 'dual-validation-framework', name: 'Dual Validation Framework', group: 'Core ecosystem', lifecycle: 'approved_planned', description: 'Internal capability validation with independent external professional or institutional validation where appropriate, preserving evidence, scope, provenance and accountability.' },
  { id: 'positive-values-framework', name: 'Universal Positive Values Framework', group: 'Core ecosystem', lifecycle: 'approved_planned', description: 'Constitutional principles for dignity, rights, fairness, accessibility, language and culture, transparency, accountability and responsible development.' },
  { id: 'verified-loved-ones-network', name: 'Verified Loved Ones Network', group: 'Business & economy', lifecycle: 'approved_planned', description: 'Privacy-preserving identity verification, explicit participant consent and Owner authorization for governed transfers, borrowing and lending with auditable limits.' },
  { id: 'vote-application', name: 'VOTE Application', group: 'Global domains', lifecycle: 'approved_planned', description: 'A planned participation and voting application using verified identity, consent, accessibility, transparent rules and auditable outcomes.' },
] as const;
