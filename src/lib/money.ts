/** Formats whole pesewas as Ghana cedis, for example "GHS 1,250.00". */
export function formatGhs(pesewas: number): string {
  const cedis = Math.floor(pesewas / 100);
  const rest = String(pesewas % 100).padStart(2, "0");
  return `GHS ${cedis.toLocaleString("en-GB")}.${rest}`;
}
