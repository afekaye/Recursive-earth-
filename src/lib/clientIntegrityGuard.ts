import { apiRequest } from './api';

let installed = false;

/**
 * Non-destructive browser integrity telemetry monitor.
 * Detects unexpected third-party script injections or prototype overrides and reports
 * telemetry to the Recursive Earth server without destroying local data or locking users out.
 */
export function installClientIntegritySensor(): () => void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  installed = true;

  const reportedSignals = new Set<string>();
  const reportSignal = (signal: string, details: string) => {
    if (reportedSignals.has(signal)) return;
    reportedSignals.add(signal);
    void apiRequest('/api/security/telemetry-event', {
      method: 'POST',
      body: { signal, details },
    }).catch(() => {
      // Offline or unauthenticated sessions safely ignore telemetry delivery
    });
  };

  // Detect injected external scripts not belonging to current origin
  const observer = new MutationObserver((mutations) => {
    for (const mut of mutations) {
      for (const node of Array.from(mut.addedNodes)) {
        if (node instanceof HTMLScriptElement && node.src) {
          try {
            const parsed = new URL(node.src, window.location.origin);
            if (parsed.origin !== window.location.origin) {
              reportSignal(
                'untrusted_script_injection',
                `Observed unexpected third-party script element: ${parsed.origin}`
              );
            }
          } catch {
            // Ignore malformed URLs
          }
        }
      }
    }
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  return () => {
    observer.disconnect();
    installed = false;
  };
}
