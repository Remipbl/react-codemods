import type {
	API,
	ASTPath,
	CallExpression,
	FileInfo,
	ImportDeclaration,
	JSCodeshift,
	VariableDeclarator,
} from "jscodeshift";

const HOOKS_TO_REMOVE = ["useMemo", "useCallback", "memo"] as const;
type HookName = (typeof HOOKS_TO_REMOVE)[number];

/**
 * Resolves the hook name from a CallExpression.
 * Handles both `useMemo(...)` and `React.useMemo(...)` forms.
 */
function getHookName(
	j: JSCodeshift,
	path: ASTPath<CallExpression>,
	importDeclaration: ImportDeclaration,
): HookName | null {
	const { callee } = path.value;

	// Named import: useMemo(...)
	if (j.Identifier.check(callee)) {
		const specifiers = importDeclaration.specifiers ?? [];
		const isImported = specifiers.some(
			(s) =>
				j.ImportSpecifier.check(s) &&
				HOOKS_TO_REMOVE.includes((s.imported as { name: string }).name as HookName) &&
				s.local?.name === callee.name,
		);
		if (isImported) return callee.name as HookName;
	}

	// Namespace import: React.useMemo(...)
	if (
		j.MemberExpression.check(callee) &&
		j.Identifier.check(callee.object) &&
		j.Identifier.check(callee.property)
	) {
		const specifiers = importDeclaration.specifiers ?? [];
		const isNamespaceOrDefault = specifiers.some(
			(s) =>
				(j.ImportDefaultSpecifier.check(s) ||
					j.ImportNamespaceSpecifier.check(s)) &&
				s.local?.name === ((callee as any).object as { name: string }).name,
		);
		if (
			isNamespaceOrDefault &&
			HOOKS_TO_REMOVE.includes(callee.property.name as HookName)
		) {
			return callee.property.name as HookName;
		}
	}

	return null;
}

/**
 * For useMemo: unwrap the factory arrow/function to extract the computed value.
 *
 * - `useMemo(() => expr, [deps])` → `expr`
 * - `useMemo(() => { return val }, [deps])` → `val`
 * - `useMemo(() => { ...stmts; return val }, [deps])` → `(() => { ...stmts; return val })()`
 *
 * For useMemo<T>: preserves the generic as a type annotation on the variable declarator.
 */
function unwrapUseMemo(
	j: JSCodeshift,
	path: ASTPath<CallExpression>,
): ReturnType<JSCodeshift["expression"]> {
	const callback = path.value.arguments[0];

	if (!callback) return path.value;

	// Arrow function with expression body: () => expr → expr
	if (
		j.ArrowFunctionExpression.check(callback) &&
		callback.params.length === 0 &&
		!j.BlockStatement.check(callback.body)
	) {
		maybeAddTypeAnnotation(j, path);
		return callback.body;
	}

	// Arrow function with block body containing only `return expr`:
	// () => { return expr } → expr
	if (
		j.ArrowFunctionExpression.check(callback) &&
		callback.params.length === 0 &&
		j.BlockStatement.check(callback.body) &&
		callback.body.body.length === 1 &&
		j.ReturnStatement.check(callback.body.body[0]) &&
		callback.body.body[0].argument
	) {
		maybeAddTypeAnnotation(j, path);
		return callback.body.body[0].argument;
	}

	// Complex block body or function expression: wrap in IIFE
	if (
		j.ArrowFunctionExpression.check(callback) ||
		j.FunctionExpression.check(callback)
	) {
		maybeAddTypeAnnotation(j, path);
		return j.callExpression(callback, []);
	}

	// Fallback: not a function (e.g. identifier) — just return as-is
	return callback;
}

/**
 * When useMemo has a generic type parameter (useMemo<T>(...)),
 * transfer it as a type annotation to the parent VariableDeclarator
 * if it doesn't already have one.
 */
function maybeAddTypeAnnotation(
	j: JSCodeshift,
	path: ASTPath<CallExpression>,
): void {
	const typeParams =
		(path.value as any).typeParameters ??
		(path.value as any).typeArguments;

	if (!typeParams) return;

	const params = (typeParams as { params?: unknown[] }).params;
	if (!params || params.length === 0) return;

	// Walk up to find the VariableDeclarator
	let current = path.parent;
	while (current && !j.VariableDeclarator.check(current.value)) {
		current = current.parent;
	}

	if (!current) return;

	const declarator = current.value as VariableDeclarator;

	// Only add if the variable doesn't already have a type annotation
	if (
		declarator.id &&
		!("typeAnnotation" in declarator.id && declarator.id.typeAnnotation)
	) {
		const typeAnnotation = j.tsTypeAnnotation(
			params[0] as Parameters<typeof j.tsTypeAnnotation>[0],
		);

		(declarator.id as { typeAnnotation?: unknown }).typeAnnotation =
			typeAnnotation;
	}
}

/**
 * Remove unused import specifiers from the react import declaration.
 * Uses the root collection to properly find and modify/remove the import.
 */
function removeUnusedSpecifiers(
	j: JSCodeshift,
	root: ReturnType<JSCodeshift>,
): void {
	root
		.find(j.ImportDeclaration, { source: { value: "react" } })
		.forEach((importPath) => {
			const specifiers = importPath.value.specifiers ?? [];
			const remaining = specifiers.filter((s) => {
				if (!j.ImportSpecifier.check(s)) return true;
				const localName = s.local?.name ?? s.imported.name;
				// Check if the specifier is still used in the code (excluding imports)
				const usages = root
					.find(j.Identifier, { name: localName })
					.filter((identPath) => {
						let parent = identPath.parent;
						while (parent) {
							if (j.ImportDeclaration.check(parent.value)) return false;
							parent = parent.parent;
						}
						return true;
					});
				return usages.length > 0;
			});

			if (remaining.length === 0) {
				importPath.prune();
			} else {
				importPath.value.specifiers = remaining;
			}
		});
}

export default function transform(
	file: FileInfo,
	api: API,
): string | undefined {
	const j = api.jscodeshift;
	const root = j(file.source);

	let isDirty = false;

	// Find the react import declaration
	const importDeclarations = root.find(j.ImportDeclaration, {
		source: { value: "react" },
	});

	if (importDeclarations.length === 0) return undefined;

	const importDecl = importDeclarations.at(0).get()
		.value as ImportDeclaration;

	root
		.find(j.CallExpression)
		.filter((path) => getHookName(j, path, importDecl) !== null)
		.filter((path) => {
			const hookName = getHookName(j, path, importDecl);
			// Skip memo() with custom comparison function (2nd argument)
			if (hookName === "memo" && path.value.arguments.length > 1) {
				return false;
			}
			return true;
		})
		.replaceWith((path) => {
			isDirty = true;

			const hookName = getHookName(j, path, importDecl);

			if (hookName === "useMemo") {
				return unwrapUseMemo(j, path);
			}

			// useCallback and memo: return first argument as-is (correct behavior)
			return path.value.arguments[0] ?? path.value;
		});

	if (isDirty) {
		removeUnusedSpecifiers(j, root);
	}

	return isDirty ? root.toSource() : undefined;
}
