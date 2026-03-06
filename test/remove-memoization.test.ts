import jscodeshift from "jscodeshift";
import { describe, expect, it } from "vitest";
import transform from "../src/remove-memoization.js";

function run(input: string, parser: "tsx" | "babel" = "tsx"): string | undefined {
	return transform(
		{ path: "test.tsx", source: input },
		{ jscodeshift: jscodeshift.withParser(parser), j: jscodeshift, stats: () => {}, report: () => {} },
	);
}

/** Normalize whitespace for comparison */
function normalize(s: string | undefined): string {
	return (s ?? "").replace(/\s+/g, " ").trim();
}

describe("remove-memoization", () => {
	describe("useCallback", () => {
		it("should unwrap useCallback (keeps the arrow function)", () => {
			const input = `
				import { useCallback } from 'react';
				function Component() {
					const handleClick = useCallback(() => {
						console.log("clicked");
					}, []);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const handleClick = () =>");
			expect(output).not.toContain("useCallback");
		});

		it("should unwrap useCallback with parameters", () => {
			const input = `
				import { useCallback } from 'react';
				function Component() {
					const handleChange = useCallback((value: string) => {
						console.log(value);
					}, []);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const handleChange = (value: string) =>");
		});
	});

	describe("useMemo — expression body", () => {
		it("should unwrap to the expression value", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ items }) {
					const count = useMemo(() => items.length, [items]);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const count = items.length");
			expect(output).not.toContain("useMemo");
			expect(output).not.toContain("() =>");
		});

		it("should unwrap ternary expression", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ a, b }) {
					const value = useMemo(() => a > b ? a : b, [a, b]);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const value = a > b ? a : b");
		});

		it("should unwrap object expression", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ x }) {
					const obj = useMemo(() => ({ key: x }), [x]);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const obj = ({ key: x })");
			expect(output).not.toContain("useMemo");
		});

		it("should unwrap array expression", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ a, b }) {
					const arr = useMemo(() => [a, b], [a, b]);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const arr = [a, b]");
		});

		it("should unwrap function call expression", () => {
			const input = `
				import { useMemo } from 'react';
				function Component() {
					const debounced = useMemo(() => debounce({ delay: 500 }, setValue), []);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain(
				"const debounced = debounce({ delay: 500 }, setValue)",
			);
		});
	});

	describe("useMemo — single-return block body", () => {
		it("should unwrap block with only a return statement", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ items }) {
					const sorted = useMemo(() => {
						return items.sort((a, b) => a - b);
					}, [items]);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain(
				"const sorted = items.sort((a, b) => a - b)",
			);
			expect(output).not.toContain("() =>");
		});
	});

	describe("useMemo — complex block body (IIFE)", () => {
		it("should wrap complex block body in IIFE", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ items }) {
					const processed = useMemo(() => {
						const filtered = items.filter(Boolean);
						const sorted = filtered.sort();
						return sorted;
					}, [items]);
				}
			`;
			const output = run(input);
			// Should become an IIFE: (() => { ... })()
			expect(normalize(output)).toContain("const processed = (() =>");
			expect(normalize(output)).toMatch(/\}\)\(\)/);
		});
	});

	describe("useMemo — TypeScript generics", () => {
		it("should preserve generic as type annotation", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ data }) {
					const actions = useMemo<Action[]>(() => {
						return data.map(d => ({ id: d.id }));
					}, [data]);
				}
			`;
			const output = run(input);
			expect(output).not.toContain("useMemo");
			expect(normalize(output)).toContain("const actions: Action[]");
		});

		it("should preserve complex generic types", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ data }) {
					const columns = useMemo<DataTableColumn<Item>[]>(() => {
						return [{ accessor: 'name' }];
					}, []);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const columns: DataTableColumn<Item>[]");
		});

		it("should not add type annotation if variable already has one", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ data }) {
					const items: Item[] = useMemo<Item[]>(() => data, [data]);
				}
			`;
			const output = run(input);
			// Should keep the existing annotation, not duplicate
			const matches = (output ?? "").match(/: Item\[\]/g);
			expect(matches?.length).toBe(1);
		});

		it("should preserve generic on expression body", () => {
			const input = `
				import { useMemo } from 'react';
				function Component() {
					const options = useMemo<ComboboxItem[]>(
						() => TIMEZONES.map(t => ({ label: t, value: t })),
						[]
					);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const options: ComboboxItem[]");
			expect(normalize(output)).toContain("TIMEZONES.map");
			expect(output).not.toContain("() =>");
		});
	});

	describe("memo", () => {
		it("should unwrap memo() to just the component", () => {
			const input = `
				import { memo } from 'react';
				const MyComponent = ({ name }) => {
					return <div>{name}</div>;
				};
				const Memoized = memo(MyComponent);
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const Memoized = MyComponent");
			expect(output).not.toContain("memo(");
		});

		it("should unwrap inline memo with component", () => {
			const input = `
				import { memo } from 'react';
				const MyComponent = memo(({ name }) => {
					return <div>{name}</div>;
				});
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const MyComponent = ({ name }) =>");
			expect(output).not.toContain("memo(");
		});
	});

	describe("React.* namespace", () => {
		it("should handle React.useMemo", () => {
			const input = `
				import React from 'react';
				function Component({ items }) {
					const count = React.useMemo(() => items.length, [items]);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const count = items.length");
			expect(output).not.toContain("useMemo");
		});

		it("should handle React.useCallback", () => {
			const input = `
				import React from 'react';
				function Component() {
					const fn = React.useCallback(() => {}, []);
				}
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const fn = () => {}");
		});

		it("should handle React.memo", () => {
			const input = `
				import React from 'react';
				const Memoized = React.memo(MyComponent);
			`;
			const output = run(input);
			expect(normalize(output)).toContain("const Memoized = MyComponent");
		});
	});

	describe("import cleanup", () => {
		it("should remove useMemo import when no longer used", () => {
			const input = `
				import { useMemo, useState } from 'react';
				function Component() {
					const [x, setX] = useState(0);
					const doubled = useMemo(() => x * 2, [x]);
				}
			`;
			const output = run(input);
			expect(output).not.toContain("useMemo");
			expect(output).toContain("useState");
		});

		it("should remove entire import if all specifiers unused", () => {
			const input = `
				import { useMemo } from 'react';
				function Component({ x }) {
					const doubled = useMemo(() => x * 2, [x]);
				}
			`;
			const output = run(input);
			expect(output).not.toContain("import");
		});

		it("should keep type imports", () => {
			const input = `
				import { useMemo, type ReactNode } from 'react';
				function Component({ x }): ReactNode {
					const doubled = useMemo(() => x * 2, [x]);
					return doubled;
				}
			`;
			const output = run(input);
			expect(output).not.toContain("useMemo");
			expect(output).toContain("ReactNode");
		});
	});

	describe("mixed hooks", () => {
		it("should handle useMemo and useCallback differently in same file", () => {
			const input = `
				import { useMemo, useCallback, useState } from 'react';
				function Component({ items }) {
					const [search, setSearch] = useState('');
					const filtered = useMemo(() => items.filter(i => i.includes(search)), [items, search]);
					const handleChange = useCallback((e) => setSearch(e.target.value), []);
				}
			`;
			const output = run(input);
			// useMemo: should be unwrapped to expression
			expect(normalize(output)).toContain(
				"const filtered = items.filter(i => i.includes(search))",
			);
			// useCallback: should keep the arrow function
			expect(normalize(output)).toContain(
				"const handleChange = (e) => setSearch(e.target.value)",
			);
		});
	});

	describe("no-op cases", () => {
		it("should return undefined when no react import", () => {
			const input = `const x = 1;`;
			expect(run(input)).toBeUndefined();
		});

		it("should return undefined when no hooks to remove", () => {
			const input = `
				import { useState } from 'react';
				function Component() {
					const [x, setX] = useState(0);
				}
			`;
			expect(run(input)).toBeUndefined();
		});
	});
});

describe("memo with custom comparison", () => {
	it("should skip memo() when it has a comparison function", () => {
		const input = `
			import { memo } from 'react';
			const MyComponent = memo(({ name }) => {
				return <div>{name}</div>;
			}, (prev, next) => prev.name === next.name);
		`;
		const output = run(input);
		// Should not transform — memo with areEqual must be preserved
		expect(output).toBeUndefined();
	});

	it("should still remove memo() without comparison function", () => {
		const input = `
			import { memo } from 'react';
			const MyComponent = memo(({ name }) => {
				return <div>{name}</div>;
			});
		`;
		const output = run(input);
		expect(output).not.toContain("memo(");
	});
});
