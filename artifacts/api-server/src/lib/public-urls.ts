const FREIGHTICS_ORIGIN = "https://freightics.olyxee.com";
const LEGACY_LOGISTICS_HOST = "logistics.olyxee.com";

/**
 * Return the hosted customer-tracking origin.
 *
 * Production previously configured PUBLIC_TRACKING_URL with the retired
 * logistics.olyxee.com hostname. Treat that exact legacy host as a migration
 * alias so stale deployment configuration cannot keep generating dead links.
 * Other configured hosts remain supported for previews and white-label
 * deployments.
 */
export function getPublicTrackingBase(): string {
  const configured = process.env.PUBLIC_TRACKING_URL?.trim();
  if (!configured) return FREIGHTICS_ORIGIN;

  try {
    const url = new URL(configured);
    if (url.hostname.toLowerCase() === LEGACY_LOGISTICS_HOST) {
      return FREIGHTICS_ORIGIN;
    }
  } catch {
    return FREIGHTICS_ORIGIN;
  }

  return configured.replace(/\/+$/, "");
}
