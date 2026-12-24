/**
 * The spec of a product, read from its repository: Markdown in `specs/` (or `spec.md`) with stable IDs.
 * Tests name the criteria they prove. There is no register beside the text that could disagree with it.
 *
 *     ### ORD-002 Pay an order
 *
 *     As a reader I want to pay by card, so that …
 *
 *     - ORD-002-AC1: A paid order cannot be paid again.
 *
 * Under its heading a criterion may be short (`- AC1: …`); a full ID may stand anywhere in the file.
 */

export interface SpecRequirement {
  /** `ORD-002`. */
  id: string;
  title: string;
  /** What stands between its heading and its first criterion. */
  statement: string;
  criteria: { id: string; text: string }[];
}

const HEADING = /^#{1,6}\s+([A-Z]{2,5}-\d{3})[:\s]\s*(.+?)\s*#*$/;
/** `- ORD-002-AC1: …`, `- **ORD-002-AC1**: …`, `- AC1 **[A]**: …` */
const CRITERION = /^\s*[-*]\s+\**(?:([A-Z]{2,5}-\d{3})-)?(AC\d+)\**(?:\s+\**\[[^\]]*\]\**)?\s*:\**\s+(.+)$/;
const NAMED = /\b[A-Z]{2,5}-\d{3}-AC\d+\b/g;
const requirementOf = (criterion: string) => criterion.replace(/-AC\d+$/, "");

export const isSpecFile = (path: string): boolean => /(^|\/)specs?\/.+\.md$/.test(path) || /(^|\/)spec\.md$/.test(path);
export const isTestFile = (path: string): boolean => /\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(path) || /(^|\/)(test_[^/]+|[^/]+_test)\.(py|go|rs)$/.test(path);

export function readSpec(markdown: string): SpecRequirement[] {
  const found: SpecRequirement[] = [];
  let current: SpecRequirement | undefined;
  let fenced = false;
  /** The criterion whose text may go on in the next line. */
  let last: { text: string } | undefined;
  const loose: SpecRequirement["criteria"] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || /^\s*(```|~~~)/.test(line)) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      current = { id: heading[1]!, title: heading[2]!, statement: "", criteria: [] };
      found.push(current);
      last = undefined;
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      current = last = undefined;
      continue;
    }
    const item = CRITERION.exec(line);
    const owner = item?.[1] ?? current?.id;
    if (item && owner) {
      const criterion = { id: `${owner}-${item[2]}`, text: item[3]!.trim() };
      last = criterion;
      (owner === current?.id ? current.criteria : loose).push(criterion);
    } else if (last && /^\s+\S/.test(line)) {
      last.text += ` ${line.trim()}`;
    } else {
      last = undefined;
      if (current && current.criteria.length === 0) current.statement += `${line}\n`;
    }
  }
  for (const criterion of loose) found.find((r) => r.id === requirementOf(criterion.id))?.criteria.push(criterion);
  return found.map((r) => ({ ...r, statement: r.statement.trim().replace(/([^\n])\n(?!\n)/g, "$1 ") }));
}

/** The criteria a test file names. */
export const criteriaNamedIn = (source: string): string[] => [...new Set(source.match(NAMED))];

export interface SpecCheck {
  requirements: SpecRequirement[];
  /** The criteria a test names. */
  tested: string[];
  /** Criteria no test names. */
  untested: string[];
  /** Named by a test, but its requirement has no such criterion (any more). */
  unknown: string[];
  /** IDs given twice. */
  repeated: string[];
}

export function checkSpec(files: Iterable<{ path: string; text: string }>): SpecCheck {
  const requirements: SpecRequirement[] = [];
  const named = new Set<string>();
  for (const { path, text } of files) {
    if (isSpecFile(path)) requirements.push(...readSpec(text));
    else if (isTestFile(path)) for (const id of criteriaNamedIn(text)) named.add(id);
  }
  const ids = requirements.flatMap((r) => [r.id, ...r.criteria.map((c) => c.id)]);
  const known = new Set(ids);
  const criteria = requirements.flatMap((r) => r.criteria.map((c) => c.id));
  return {
    requirements,
    tested: [...new Set(criteria)].filter((id) => named.has(id)),
    untested: [...new Set(criteria)].filter((id) => !named.has(id)),
    // another product's IDs in a fixture are none of this spec's
    unknown: [...named].filter((id) => !known.has(id) && known.has(requirementOf(id))).sort(),
    repeated: [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))],
  };
}
