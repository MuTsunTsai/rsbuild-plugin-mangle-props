import ts from "typescript";

/**
 * - `access`: `a.$x`; renamed.
 * - `decl`: value-level definition (class member, object literal key,
 *   enum member); renamed.
 * - `type`: member of an interface, type literal, or ambient declaration;
 *   renamed for consistency, but erased by the compiler anyway.
 * - `shorthand`: `{ $x }` in object literals or binding patterns;
 *   expanded when renamed.
 * - `binding`: `{ $x: a }` in binding patterns; renamed.
 * - `string`: `a["$x"]`, `"$x" in a`, a string argument of a decorator call
 *   such as `@watch("$x")`, or a string annotated with `/* @__KEY__ *\/`;
 *   renamed.
 * - `param`: TypeScript parameter property,
 *   and references to it in the constructor; renamed.
 * - `namespace`: `ns.$x` where `ns` is a namespace import; never renamed.
 * - `scoped`: identifier (declaration or reference) in the body of a
 *   TypeScript namespace; renamed if the name is declared in a namespace.
 *   This is needed since the members of namespaces are compiled into
 *   property assignments using the names of the declarations.
 * - `outer`: declaration of a variable, function, class etc. outside of
 *   namespaces; never renamed, but used for detecting ambiguous names.
 */
export type SiteKind =
	"access" | "decl" | "type" | "shorthand" | "binding" |
	"string" | "param" | "namespace" | "scoped" | "outer";

export interface Site {
	kind: SiteKind;
	name: string;
	/** Start of the text to replace. */
	start: number;
	/** End of the text to replace. */
	end: number;
	/** Whether the site is in the body of a namespace. */
	inNamespace: boolean;
	/** Whether the site declares a local name (variable, function etc.). */
	declaration: boolean;
	/**
	 * Whether the declaration may be visible in other files,
	 * i.e. it is in a script (not a module) or in an ambient context.
	 */
	global: boolean;
}

interface WalkState {
	/** Whether we're in an ambient (or type-only) context. */
	ambient: boolean;
	/** Whether we're in the body of a (non-ambient) namespace. */
	inNamespace: boolean;
	/** Names of parameter properties in the current constructor. */
	paramProps?: Set<string>;
}

/**
 * Parses a TypeScript (or JavaScript) source and lists all sites where
 * a property name matching the given pattern appears.
 * @param allStrings Also report all other string literals matching the
 * pattern (as `string` sites). This is used for scanning dependencies.
 */
export function findSites(
	code: string, fileName: string, pattern: RegExp, allStrings = false
): Site[] {
	return new Walker(parse(code, fileName), pattern, allStrings).walk();
}

class Walker {

	private readonly _sites: Site[] = [];
	private readonly _added = new Set<ts.Node>();
	private readonly _namespaces: Set<string>;
	private _state: WalkState = { ambient: false, inNamespace: false };

	constructor(
		private readonly _sf: ts.SourceFile,
		private readonly _pattern: RegExp,
		private readonly _allStrings: boolean
	) {
		this._namespaces = getNamespaceImports(_sf);
	}

	public walk(): Site[] {
		this._state.ambient = this._sf.isDeclarationFile;
		this._visit(this._sf, undefined);
		return this._sites;
	}

	private _visit(node: ts.Node, parent: ts.Node | undefined): void {
		const saved = this._state;
		if(isAmbientRoot(node)) this._state = { ...saved, ambient: true };

		// The order matters; the first matching handler wins.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		this._access(node) ||
			this._declaration(node) ||
			this._binding(node, parent) ||
			this._other(node, parent);

		if(ts.isConstructorDeclaration(node)) {
			this._state = { ...this._state, paramProps: getParamProps(node) };
		}
		if(ts.isModuleBlock(node) && !this._state.ambient) {
			this._state = { ...this._state, inNamespace: true };
		}
		ts.forEachChild(node, child => this._visit(child, node));
		this._state = saved;
	}

	/** `a.$x`, `a["$x"]`, `"$x" in a` */
	private _access(node: ts.Node): boolean {
		if(ts.isPropertyAccessExpression(node)) {
			const obj = node.expression;
			const isNs = ts.isIdentifier(obj) && this._namespaces.has(obj.text);
			this._add(node.name, isNs ? "namespace" : "access");
		} else if(ts.isElementAccessExpression(node)) {
			this._add(node.argumentExpression, "string");
		} else if(isInExpression(node)) {
			this._add(node.left, "string");
		} else {
			return false;
		}
		return true;
	}

	/** Class members, object literal keys, enum members, signatures. */
	private _declaration(node: ts.Node): boolean {
		if(isMemberDeclaration(node)) {
			this._add(node.name, this._state.ambient ? "type" : "decl");
		} else if(ts.isPropertySignature(node) || ts.isMethodSignature(node)) {
			this._add(node.name, "type");
		} else if(ts.isShorthandPropertyAssignment(node)) {
			this._add(node.name, "shorthand");
		} else {
			return false;
		}
		return true;
	}

	/** `{ $x }` or `{ $x: a }` in object binding patterns. */
	private _binding(node: ts.Node, parent: ts.Node | undefined): boolean {
		if(!ts.isBindingElement(node)) return false;
		if(!parent || !ts.isObjectBindingPattern(parent)) return false;
		if(node.propertyName) this._add(node.propertyName, "binding");
		// This also declares a local variable.
		else if(ts.isIdentifier(node.name)) this._add(node.name, "shorthand", true);
		return true;
	}

	private _other(node: ts.Node, parent: ts.Node | undefined): boolean {
		const { paramProps } = this._state;
		if(this._added.has(node)) return false;
		if(isParamProp(node)) {
			this._add(node.name, "param");
		} else if(isStringLike(node) && this._isKey(node)) {
			this._add(node, "string");
		} else if(!ts.isIdentifier(node)) {
			return false;
		} else if(paramProps && paramProps.has(node.text)) {
			// TypeScript uses the same name for the parameter and the property.
			this._add(node, "param");
		} else {
			return this._identifier(node, parent);
		}
		return true;
	}

	/**
	 * Whether the string is annotated with `/* @__KEY__ *\/`,
	 * the same as esbuild.
	 */
	private _hasKeyAnnotation(node: ts.Node): boolean {
		const text = this._sf.text;
		// Comments on the same line as the previous token count as trailing.
		const comments = [
			...ts.getTrailingCommentRanges(text, node.pos) ?? [],
			...ts.getLeadingCommentRanges(text, node.pos) ?? [],
		];
		return comments.some(
			c => KEY_ANNOTATION.test(text.slice(c.pos, c.end))
		);
	}

	/** Whether a string literal (not in property access) is a property name. */
	private _isKey(node: ts.Node): boolean {
		return this._allStrings || this._hasKeyAnnotation(node);
	}

	/** Identifiers that are not property names. */
	private _identifier(
		node: ts.Identifier, parent: ts.Node | undefined
	): boolean {
		const declaration = isDeclarationName(node, parent);
		const { ambient, inNamespace } = this._state;
		if(inNamespace && !ambient) this._add(node, "scoped", declaration);
		else if(declaration) this._add(node, "outer", true);
		else return false;
		return true;
	}

	private _add(node: ts.Node, kind: SiteKind, declaration = false): void {
		let start = node.getStart(this._sf), end = node.end, name: string;
		if(isStringLike(node)) {
			name = node.text;
			start++;
			end--;
		} else if(ts.isIdentifier(node)) {
			name = node.text;
		} else {
			return; // computed names, private identifiers, numbers etc.
		}
		if(!this._pattern.test(name)) return;
		this._added.add(node);
		const { inNamespace, ambient } = this._state;
		// Being conservative, ambient declarations are considered global even
		// in modules (they may be in `declare global`).
		const global = declaration &&
			(ambient || !ts.isExternalModule(this._sf));
		this._sites.push({
			kind, name, start, end, inNamespace, declaration, global,
		});
	}
}

const KEY_ANNOTATION = /^\/\*\s*[@#]__KEY__\s*\*\/$/;

const DECLARATION_KINDS = new Set([
	ts.SyntaxKind.VariableDeclaration,
	ts.SyntaxKind.FunctionDeclaration,
	ts.SyntaxKind.FunctionExpression,
	ts.SyntaxKind.ClassDeclaration,
	ts.SyntaxKind.ClassExpression,
	ts.SyntaxKind.EnumDeclaration,
	ts.SyntaxKind.ModuleDeclaration,
	ts.SyntaxKind.Parameter,
	ts.SyntaxKind.BindingElement,
	ts.SyntaxKind.ImportClause,
	ts.SyntaxKind.ImportSpecifier,
	ts.SyntaxKind.NamespaceImport,
	ts.SyntaxKind.ImportEqualsDeclaration,
]);

/**
 * Whether the identifier is the name of a declaration of a local binding.
 */
function isDeclarationName(
	node: ts.Identifier, parent: ts.Node | undefined
): boolean {
	if(!parent || !DECLARATION_KINDS.has(parent.kind)) return false;
	return (parent as ts.Node & { name?: ts.Node }).name === node;
}

type MemberDeclaration =
	ts.PropertyDeclaration | ts.MethodDeclaration |
	ts.GetAccessorDeclaration | ts.SetAccessorDeclaration |
	ts.PropertyAssignment | ts.EnumMember;

function isMemberDeclaration(node: ts.Node): node is MemberDeclaration {
	return ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node) ||
		ts.isGetAccessorDeclaration(node) ||
		ts.isSetAccessorDeclaration(node) ||
		ts.isPropertyAssignment(node) || ts.isEnumMember(node);
}

function isInExpression(node: ts.Node): node is ts.BinaryExpression {
	return ts.isBinaryExpression(node) &&
		node.operatorToken.kind == ts.SyntaxKind.InKeyword;
}

function isStringLike(
	node: ts.Node
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
	return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

/**
 * Whether the node starts an ambient or type-only context.
 */
function isAmbientRoot(node: ts.Node): boolean {
	return hasModifier(node, ts.SyntaxKind.DeclareKeyword) ||
		ts.isTypeNode(node) ||
		ts.isInterfaceDeclaration(node) ||
		ts.isTypeAliasDeclaration(node);
}

type ParamProp = ts.ParameterDeclaration & { name: ts.Identifier };

function isParamProp(node: ts.Node): node is ParamProp {
	// `getModifiers()` excludes decorators.
	return ts.isParameter(node) && ts.isIdentifier(node.name) &&
		(ts.getModifiers(node)?.length ?? 0) > 0;
}

function getParamProps(node: ts.ConstructorDeclaration): Set<string> {
	return new Set(node.parameters.filter(isParamProp).map(p => p.name.text));
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
	if(!ts.canHaveModifiers(node)) return false;
	return ts.getModifiers(node)?.some(m => m.kind == kind) ?? false;
}

/**
 * Lists the local names of namespace imports (`import * as ns from "..."`).
 */
function getNamespaceImports(sf: ts.SourceFile): Set<string> {
	const result = new Set<string>();
	for(const statement of sf.statements) {
		if(!ts.isImportDeclaration(statement)) continue;
		const bindings = statement.importClause?.namedBindings;
		if(bindings && ts.isNamespaceImport(bindings)) {
			result.add(bindings.name.text);
		}
	}
	return result;
}

function parse(code: string, fileName: string): ts.SourceFile {
	const kind = /\.(c|m)?js$/.test(fileName) ?
		ts.ScriptKind.JS : ts.ScriptKind.TS;
	return ts.createSourceFile(
		fileName, code, ts.ScriptTarget.Latest, false, kind
	);
}

/**
 * Lists the names exported by a module, including `export { a as b }`.
 *
 * These are never mangled, since modules can be imported as namespace objects
 * (including dynamic imports), and the bundler can mangle them anyway.
 * Members of TypeScript namespaces are not included; see `scoped` sites.
 */
export function findExports(code: string, fileName: string): string[] {
	const result: string[] = [];
	collectExports(parse(code, fileName).statements, result);
	return result;
}

function collectExports(
	statements: readonly ts.Statement[], result: string[]
): void {
	for(const statement of statements) {
		if(ts.isExportDeclaration(statement)) {
			const clause = statement.exportClause;
			if(clause && ts.isNamedExports(clause)) {
				for(const e of clause.elements) result.push(e.name.text);
			}
		} else if(hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
			collectDeclarationNames(statement, result);
		}
	}
}

function collectDeclarationNames(
	statement: ts.Statement, result: string[]
): void {
	if(ts.isVariableStatement(statement)) {
		for(const d of statement.declarationList.declarations) {
			collectBindingNames(d.name, result);
		}
	} else if(
		ts.isFunctionDeclaration(statement) ||
		ts.isClassDeclaration(statement) ||
		ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)
	) {
		const name = statement.name;
		if(name && ts.isIdentifier(name)) result.push(name.text);
	}
}

function collectBindingNames(name: ts.BindingName, result: string[]): void {
	if(ts.isIdentifier(name)) {
		result.push(name.text);
	} else {
		for(const e of name.elements) {
			if(!ts.isOmittedExpression(e)) collectBindingNames(e.name, result);
		}
	}
}
