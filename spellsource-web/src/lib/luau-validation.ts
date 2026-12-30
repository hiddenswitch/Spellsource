// Lines are one-based Luau VM statement counters. A probe is a synthetic
// validation run, independent of any particular live game or preview.
export interface LuauLineCoverage {
  covered: number;
  total: number;
  missed: number[];
  hits: Record<string, number>;
}

export interface LuauValidation {
  hooks: string[];
  bindings: string[];
  programs: Array<{ name: string; coverage: LuauLineCoverage | null }>;
}

export function summarizeLuauValidation(report: LuauValidation) {
  return report.programs.map(({name, coverage}) => {
    if (!coverage) return `${name} validated, coverage unavailable`;
    const { covered, total, missed } = coverage;
    const gap = missed.length ? ` (unreached lines ${missed.slice(0, 12).join(", ")}${missed.length > 12 ? "…" : ""})` : "";
    return `${name} ${covered}/${total} lines${gap}`;
  }).join(" · ");
}
