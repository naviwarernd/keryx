import type { MalwareScanner, ScanResult } from "./types";

/**
 * Malware scanner adapters. No real scanner is integrated (ADR 0010). The not-configured scanner reports NOT_CONFIGURED,
 * which the service treats as "blocked": an asset leaves quarantine only on a CLEAN result or an audited admin override with a reason.
 */

/** The standard EICAR antivirus test string, split so this file is not itself flagged by scanners. */
export const EICAR_TEST_STRING = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export const notConfiguredScanner: MalwareScanner = {
  kind: "not-configured",
  async scan(): Promise<ScanResult> {
    return { status: "NOT_CONFIGURED", engine: "none" };
  },
};

/** Test adapter: INFECTED when the bytes contain the EICAR string, otherwise CLEAN. Not a real scanner. */
export const testScanner: MalwareScanner = {
  kind: "test",
  async scan(bytes: Uint8Array): Promise<ScanResult> {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
    return { status: text.includes(EICAR_TEST_STRING) ? "INFECTED" : "CLEAN", engine: "test-eicar" };
  },
};
