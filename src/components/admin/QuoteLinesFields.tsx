import { inputClass, labelClass } from "@/components/admin/styles";
import type { LineDto } from "@/modules/quotes/types";

export type PlacementChoice = { id: string; title: string; format: string; siteTitle: string };

type Props = { placements: PlacementChoice[]; lines?: LineDto[]; rows: number };

const scopeNoteOf = (line: LineDto | undefined): string => {
  const snap = line?.scopeSnapshot as { scopeNote?: string | null } | null | undefined;
  return snap?.scopeNote ?? "";
};

/**
 * Indexed line rows for the quote forms (`line-0-placement`, `line-0-media`, ...). Empty rows are ignored by the action.
 * Nothing is prefilled except the values of an existing draft: every price is typed by the founder, in whole pesewas.
 */
export function QuoteLinesFields({ placements, lines = [], rows }: Props) {
  const total = Math.max(rows, lines.length);
  return (
    <div className="space-y-4">
      {Array.from({ length: total }, (_, i) => {
        const line = lines[i];
        const id = (name: string) => `line-${i}-${name}`;
        const n = i + 1;
        return (
          <fieldset key={i} className="grid min-w-0 gap-3 rounded-lg border border-midnight/30 p-3 sm:grid-cols-2 lg:grid-cols-3" data-testid={`line-row-${i}`}>
            <legend className="px-1 font-bold">Line {n}</legend>
            <div className="sm:col-span-2 lg:col-span-3">
              <label htmlFor={id("placement")} className={labelClass}>Placement (leave empty for a prospect placement)</label>
              <select id={id("placement")} name={id("placement")} defaultValue={line?.placementId ?? ""} className={inputClass}>
                <option value="">Prospect placement (conditional)</option>
                {placements.map((p) => (
                  <option key={p.id} value={p.id}>{p.siteTitle} / {p.title} ({p.format.toLowerCase()})</option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor={id("format")} className={labelClass}>Format</label>
              <select id={id("format")} name={id("format")} defaultValue={line?.format ?? "WALL"} className={inputClass}>
                <option value="WALL">Wall</option>
                <option value="SCREEN">Screen</option>
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor={id("start")} className={labelClass}>First day</label>
              <input id={id("start")} name={id("start")} type="date" defaultValue={line?.startDate ?? ""} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor={id("end")} className={labelClass}>End date (exclusive, the first day it no longer runs)</label>
              <input id={id("end")} name={id("end")} type="date" defaultValue={line?.endDate ?? ""} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor={id("quantity")} className={labelClass}>Quantity</label>
              <input id={id("quantity")} name={id("quantity")} inputMode="numeric" defaultValue={line ? String(line.quantity) : ""} className={inputClass} />
            </div>
            {(
              [
                ["rate", "Unit rate (pesewas)", line?.unitRatePesewas],
                ["media", "Media (pesewas)", line?.mediaPesewas],
                ["production", "Production (pesewas)", line?.productionPesewas],
                ["discount", "Discount (pesewas)", line?.discountPesewas],
                ["tax", "Tax amount (pesewas)", line?.taxPesewas],
              ] as const
            ).map(([name, text, value]) => (
              <div key={name} className="min-w-0">
                <label htmlFor={id(name)} className={labelClass}>{text}</label>
                <input id={id(name)} name={id(name)} inputMode="numeric" autoComplete="off" defaultValue={value ?? ""} className={inputClass} />
              </div>
            ))}
            <div className="min-w-0">
              <label htmlFor={id("taxLabel")} className={labelClass}>Tax label (optional)</label>
              <input id={id("taxLabel")} name={id("taxLabel")} maxLength={80} defaultValue={line?.taxLabel ?? ""} className={inputClass} />
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label htmlFor={id("scope")} className={labelClass}>Scope note (required for a prospect placement)</label>
              <input id={id("scope")} name={id("scope")} maxLength={500} defaultValue={scopeNoteOf(line)} className={inputClass} />
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label htmlFor={id("rationale")} className={labelClass}>Allocation rationale (optional)</label>
              <input id={id("rationale")} name={id("rationale")} maxLength={500} defaultValue={line?.allocationRationale ?? ""} className={inputClass} />
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
