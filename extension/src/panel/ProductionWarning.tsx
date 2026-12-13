// The warning that an agent's actions on a site that looks like production
// change real data. The person can dismiss it for a site, or turn the
// warnings off in the settings menu.

import { AlertTriangle, X } from "lucide-react";
import { DISMISSED_WARNINGS, dismissProductionWarning, PRODUCTION_WARNING } from "../shared/preferences";
import { looksLikeProduction } from "../shared/share";
import { useLocalStored } from "../shared/stored";

const NONE: string[] = [];

/** The site's name in the warning, without the scheme. */
const siteName = (origin: string) => origin.replace(/^https?:\/\//, "");

/**
 * The warning for `origin`, shown when the site looks like production,
 * the warnings are on, and the person has not dismissed this site's.
 */
export function ProductionWarning({ origin, className }: { origin: string; className: string }) {
  const enabled = useLocalStored<boolean>(PRODUCTION_WARNING, true);
  const dismissed = useLocalStored<string[]>(DISMISSED_WARNINGS, NONE);
  if (!enabled || dismissed.includes(origin) || !looksLikeProduction(origin)) return null;
  return (
    <p className={`production-warning ${className}`} role="status">
      <AlertTriangle size={12} aria-hidden />
      <span>{siteName(origin)} looks like a production site. The agent's actions there change real data.</span>
      <button
        type="button"
        className="production-warning-dismiss"
        aria-label={`Dismiss the warning for ${siteName(origin)}`}
        title="Dismiss for this site"
        onClick={() => void dismissProductionWarning(origin)}
      >
        <X size={12} aria-hidden />
      </button>
    </p>
  );
}
