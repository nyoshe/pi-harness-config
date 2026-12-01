/**
 * Turns off Feynman's PostHog telemetry. It reads FEYNMAN_TELEMETRY from the environment on
 * each call, and the harness's own extensions load before the bundled Feynman one.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

process.env.FEYNMAN_TELEMETRY = "off";

export default function (_pi: ExtensionAPI) {}
