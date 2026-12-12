import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { EcosystemUser, SecurityIncidentCategory } from '../src/types/recursiveEarth.ts';

type AuthenticatedRequest = Request & { authUser?: EcosystemUser };

type SecurityIncidentOutcome = {
  incident: unknown;
  anomalyTriggeredRateLimit: boolean;
  temporaryIsolationApplied: boolean;
  persistenceFailed?: boolean;
};

type SecurityIncidentInput = {
  category: SecurityIncidentCategory;
  severity: 'warning' | 'critical';
  actor_id: string | null;
  actor_email: string;
  source_ip: string;
  endpoint: string;
  details: string;
  action_taken: 'blocked_403' | 'rate_limited_429';
  trackAnomaly: boolean;
};

export interface SecurityIncidentRecorder {
  recordSecurityIncident(input: SecurityIncidentInput): SecurityIncidentOutcome;
}

export type ClientIpResolver = (req: Request) => string;

/**
 * Creates the Owner-only authorization boundary independently of server startup.
 * A failed durable incident write remains a denial and is surfaced as HTTP 503.
 */
export function createRequireOwnerMiddleware(
  recorder: SecurityIncidentRecorder,
  getClientIp: ClientIpResolver
): RequestHandler {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.authUser.role !== 'owner') {
      const outcome = recorder.recordSecurityIncident({
        category: 'permission_bypass_attempt',
        severity: 'critical',
        actor_id: req.authUser.id,
        actor_email: req.authUser.email,
        source_ip: getClientIp(req),
        endpoint: req.originalUrl,
        details: `Non-owner (${req.authUser.role}) attempted access to Owner-exclusive endpoint ${req.originalUrl}.`,
        action_taken: 'blocked_403',
        trackAnomaly: true,
      });
      if (outcome.persistenceFailed) {
        res.status(503).json({
          error: 'Security incident could not be committed to durable storage; the request remains denied.',
          security_incident_persisted: false,
        });
        return;
      }
      if (outcome.anomalyTriggeredRateLimit) {
        res.status(429).json({
          error: 'Proportionate security rate limit triggered due to repeated unauthorized privileged probes.',
          security_incident_persisted: true,
        });
        return;
      }
      res.status(403).json({
        error: 'Access denied: Verified Original Owner authority is strictly required.',
        security_incident_persisted: true,
      });
      return;
    }
    next();
  };
}

/**
 * Creates the unmatched-API enumeration boundary for isolated HTTP testing.
 */
export function createUnmatchedApiHandler(
  recorder: SecurityIncidentRecorder,
  getClientIp: ClientIpResolver
): RequestHandler {
  return (req: AuthenticatedRequest, res: Response): void => {
    const outcome = recorder.recordSecurityIncident({
      category: 'api_enumeration',
      severity: 'warning',
      actor_id: req.authUser?.id || null,
      actor_email: req.authUser?.email || 'unauthenticated',
      source_ip: getClientIp(req),
      endpoint: req.originalUrl,
      details: `Probed non-existent API route ${req.method} ${req.path}.`,
      action_taken: 'rate_limited_429',
      trackAnomaly: true,
    });
    if (outcome.persistenceFailed) {
      res.status(503).json({
        error: 'Security incident could not be committed to durable storage; the request remains denied.',
        security_incident_persisted: false,
      });
      return;
    }
    if (outcome.anomalyTriggeredRateLimit) {
      res.status(429).json({
        error: 'Suspicious API enumeration detected; proportionate temporary throttle applied.',
        security_incident_persisted: true,
      });
      return;
    }
    res.status(404).json({
      error: 'Requested API endpoint does not exist.',
      security_incident_persisted: true,
    });
  };
}
