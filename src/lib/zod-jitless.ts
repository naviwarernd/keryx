import { z } from "zod";

/**
 * Zod 4 probes `new Function("")` to decide whether it may compile fast parsers. Under a CSP without
 * 'unsafe-eval' the probe is caught but still reports a violation. Browser bundles import this module
 * first (before any schema is created) so the probe is skipped. Parsing behaviour is identical.
 */
z.config({ jitless: true });
