import { describe, expect, it } from "vitest";
import { checkSpec, isSpecFile, isTestFile, readSpec } from "./spec.ts";

const SPEC = `# Orders

## ORD-001 Place an order

As a reader I want to order,
so that I get the book.

- ORD-001-AC1: An order has at least
  one article.
- **ORD-001-AC2**: It is refused without one, see ORD-009-AC1.

Some closing words.

### ORD-002: Pay

- ORD-002-AC1: A paid order is not paid again.

## Notes

- ORD-002-AC2: Given elsewhere in the file.
- XYZ-001-AC1: of no requirement here

#### FED-001 Feed

- AC1: In short.
- AC2 **[A]**: With a mark.

\`\`\`
### ABC-001 In an example
\`\`\`
`;

describe("the spec of a product", () => {
  it("reads requirements with statement and criteria", () => {
    expect(readSpec(SPEC)).toEqual([
      {
        id: "ORD-001",
        title: "Place an order",
        statement: "As a reader I want to order, so that I get the book.",
        criteria: [
          { id: "ORD-001-AC1", text: "An order has at least one article." },
          { id: "ORD-001-AC2", text: "It is refused without one, see ORD-009-AC1." },
        ],
      },
      { id: "ORD-002", title: "Pay", statement: "", criteria: [{ id: "ORD-002-AC1", text: "A paid order is not paid again." }, { id: "ORD-002-AC2", text: "Given elsewhere in the file." }] },
      { id: "FED-001", title: "Feed", statement: "", criteria: [{ id: "FED-001-AC1", text: "In short." }, { id: "FED-001-AC2", text: "With a mark." }] },
    ]);
  });

  it("finds criteria without a test, tests of gone criteria, and IDs given twice", () => {
    const check = checkSpec([
      { path: "specs/orders.md", text: SPEC },
      { path: "docs/spec.md", text: "## ORD-002 Again" },
      { path: "test/orders.test.ts", text: `it("ORD-001-AC1, ORD-001-AC5: x"); it("OTHER ABC-001-AC1")` },
      { path: "src/orders.ts", text: "// ORD-002-AC1" },
    ]);
    expect(check).toMatchObject({ tested: ["ORD-001-AC1"], untested: ["ORD-001-AC2", "ORD-002-AC1", "ORD-002-AC2", "FED-001-AC1", "FED-001-AC2"], unknown: ["ORD-001-AC5"], repeated: ["ORD-002"] });
  });

  it("knows the files", () => {
    expect(["specs/a.md", "spec.md", "docs/specs/x/y.md"].every(isSpecFile)).toBe(true);
    expect(["README.md", "specs/a.ts"].some(isSpecFile)).toBe(false);
    expect(["a.test.ts", "B.stories.tsx", "e2e/a.spec.ts", "tests/test_a.py"].every(isTestFile)).toBe(true);
    expect(["src/a.ts", "contest.ts"].some(isTestFile)).toBe(false);
  });
});
