import path from "node:path";
import ts from "typescript";

/**
 * Finds the names used in the packages that can still be mangled,
 * since the type checker shows that none of their usages in the sources
 * are bound to the members of the packages. All the files using the names
 * must be checked (Vue SFCs are not, for example).
 * Returns an empty set if no tsconfig is given.
 * @param names Names in the sources, with the files (relative to the root,
 * with `/`) using them.
 * @param libTokens Names used in the packages.
 */
export function findTypedSafe(
	options: { root: string, tsconfig?: string[], sources: string[] },
	names: Map<string, { files: Set<string> }>,
	libTokens: Set<string>
): Set<string> {
	const { root, tsconfig, sources } = options;
	if(!tsconfig?.length) return new Set();
	const targets = new Set([...names.keys()].filter(n => libTokens.has(n)));
	const { covered, unsafe } = analyzeTypes(root, tsconfig, sources, targets);
	return new Set([...targets].filter(n =>
		!unsafe.has(n) &&
		[...names.get(n)!.files].every(f => covered.has(f))
	));
}

export interface TypedAnalysis {
	/** Source files (relative to the root, with `/`) checked with types. */
	covered: Set<string>;
	/**
	 * Names that are bound to the members of the dependencies somewhere in
	 * the checked files, or whose bindings cannot be determined.
	 */
	unsafe: Set<string>;
}

/**
 * Uses the type checker to find out whether the properties with the given
 * names in the sources are bound to the members declared in the dependencies
 * (or anywhere outside the sources), in which case they cannot be mangled.
 *
 * A property is bound to a member of a dependency if:
 * - it accesses the member (`a.$x`, `a["$x"]`, `const { $x } = a`);
 * - it overrides or implements the member of a base class or an interface;
 * - it is in an object literal contextually typed by a type of a dependency;
 * - it belongs to a value passed to (or assigned as) a type of a dependency
 *   that has the member.
 *
 * If the type of the object is `any` or unknown, the binding cannot be
 * determined, and the name is considered unsafe.
 */
export function analyzeTypes(
	root: string,
	tsconfigs: string[],
	sources: string[],
	names: Set<string>
): TypedAnalysis {
	const result: TypedAnalysis = { covered: new Set(), unsafe: new Set() };
	const sourceDirs = sources.map(s => normalize(path.resolve(root, s)) + "/");
	const isSource = (file: string): boolean => {
		const f = normalize(file);
		return !f.includes("/node_modules/") &&
			sourceDirs.some(d => f.startsWith(d));
	};

	const getSourceFile = createSourceFileCache();
	for(const config of expandReferences(root, tsconfigs)) {
		const host = ts.createCompilerHost(config.options);
		host.getSourceFile = getSourceFile(config.options, host);
		const program = ts.createProgram({
			rootNames: config.fileNames,
			options: config.options,
			projectReferences: config.projectReferences,
			host,
		});
		const checker = new BindingChecker(
			program.getTypeChecker(), names, isSource, result.unsafe
		);
		for(const sf of program.getSourceFiles()) {
			// Declaration files in the sources are checked too, since they may
			// extend the types of the dependencies.
			if(!isSource(sf.fileName)) continue;
			const rel = normalize(path.relative(root, sf.fileName));
			// Already checked in another project
			if(result.covered.has(rel)) continue;
			result.covered.add(rel);
			checker.check(sf);
		}
	}
	return result;
}

/**
 * Shares the parsed source files (most notably the declarations of the
 * dependencies) among the programs, like the document registry of the
 * TypeScript language service.
 */
function createSourceFileCache(): (
	options: ts.CompilerOptions, host: ts.CompilerHost
) => ts.CompilerHost["getSourceFile"] {
	const cache = new Map<string, ts.SourceFile | undefined>();
	return (options, host) => {
		const original = host.getSourceFile.bind(host);
		// Options affecting parsing and binding
		const settings = JSON.stringify([
			options.target, options.module, options.moduleResolution,
			options.jsx, options.strict, options.alwaysStrict,
			options.experimentalDecorators, options.allowJs,
		]);
		return (fileName, version, ...rest) => {
			const key = JSON.stringify([
				fileName,
				typeof version == "object" ?
					[version.languageVersion, version.impliedNodeFormat] :
					version,
				settings,
			]);
			if(!cache.has(key)) {
				cache.set(key, original(fileName, version, ...rest));
			}
			return cache.get(key);
		};
	};
}

function normalize(file: string): string {
	return file.replace(/\\/g, "/");
}

/** Parses the tsconfig files, following project references. */
function expandReferences(
	root: string, tsconfigs: string[]
): ts.ParsedCommandLine[] {
	const result: ts.ParsedCommandLine[] = [];
	const visited = new Set<string>();
	const host: ts.ParseConfigFileHost = {
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic: d => {
			throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
		},
	};
	const visit = (file: string): void => {
		if(visited.has(file)) return;
		visited.add(file);
		const config = ts.getParsedCommandLineOfConfigFile(file, {}, host);
		if(!config) return;
		if(config.fileNames.length) result.push(config);
		for(const ref of config.projectReferences ?? []) {
			visit(ts.resolveProjectReferencePath(ref));
		}
	};
	for(const file of tsconfigs) visit(path.resolve(root, file));
	return result;
}

class BindingChecker {

	constructor(
		private readonly _checker: ts.TypeChecker,
		private readonly _names: Set<string>,
		private readonly _isSource: (file: string) => boolean,
		private readonly _unsafe: Set<string>
	) { }

	public check(sf: ts.SourceFile): void {
		const visit = (node: ts.Node): void => {
			this._checkNode(node);
			ts.forEachChild(node, visit);
		};
		visit(sf);
	}

	private _checkNode(node: ts.Node): void {
		if(ts.isPropertyAccessExpression(node)) {
			this._checkAccess(node.name, node.expression);
		} else if(ts.isElementAccessExpression(node)) {
			const arg = node.argumentExpression;
			if(ts.isStringLiteralLike(arg)) {
				this._checkAccess(arg, node.expression);
			}
		} else if(ts.isBindingElement(node)) {
			this._checkBinding(node);
		} else if(ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
			this._checkHeritage(node);
		} else if(ts.isObjectLiteralExpression(node)) {
			this._checkContextual(node);
		}
		if(ts.isExpression(node) && !ts.isObjectLiteralExpression(node)) {
			this._checkFlow(node);
		}
	}

	/** `a.$x` or `a["$x"]` */
	private _checkAccess(name: ts.Node, obj: ts.Expression): void {
		const text = (name as ts.Identifier | ts.StringLiteralLike).text;
		if(!this._names.has(text)) return;
		const symbol = this._checker.getSymbolAtLocation(name);
		if(symbol) this._checkSymbol(text, symbol);
		else this._checkProperty(text, this._checker.getTypeAtLocation(obj));
	}

	/** `const { $x } = a` or `const { $x: b } = a` */
	private _checkBinding(node: ts.BindingElement): void {
		if(!ts.isObjectBindingPattern(node.parent)) return;
		const name = node.propertyName ?? node.name;
		if(!ts.isIdentifier(name) && !ts.isStringLiteralLike(name)) return;
		if(!this._names.has(name.text)) return;
		const type = this._checker.getTypeAtLocation(node.parent);
		this._checkProperty(name.text, type);
	}

	/** Members overriding or implementing those of base types. */
	private _checkHeritage(
		node: ts.ClassLikeDeclaration | ts.InterfaceDeclaration
	): void {
		const bases: ts.Type[] = [];
		for(const clause of node.heritageClauses ?? []) {
			for(const type of clause.types) {
				bases.push(this._checker.getTypeAtLocation(type));
			}
		}
		if(!bases.length) return;
		for(const member of node.members) {
			const name = member.name;
			if(!name || !ts.isIdentifier(name) || !this._names.has(name.text)) {
				continue;
			}
			for(const base of bases) {
				const prop = this._checker.getPropertyOfType(base, name.text);
				if(prop) this._checkSymbol(name.text, prop);
			}
		}
	}

	/** Object literals contextually typed by types of dependencies. */
	private _checkContextual(node: ts.ObjectLiteralExpression): void {
		const type = this._checker.getContextualType(node);
		if(!type) return;
		for(const prop of node.properties) {
			const name = prop.name;
			if(!name || !ts.isIdentifier(name) || !this._names.has(name.text)) {
				continue;
			}
			const target = this._checker.getPropertyOfType(type, name.text);
			if(target) this._checkSymbol(name.text, target);
		}
	}

	/**
	 * Values (such as class instances) passed to or assigned as a type
	 * having members declared in a dependency, where the values have
	 * members of our own with the same names.
	 *
	 * It is the members, not the types, that matter: passing an object of
	 * the dependency to the dependency is fine, and so is passing our object
	 * as `Partial<T>` (which is declared in the TypeScript library) of our `T`.
	 */
	private _checkFlow(node: ts.Expression): void {
		const target = this._checker.getContextualType(node);
		if(!target) return;
		let source: ts.Type | undefined;
		for(const prop of this._checker.getPropertiesOfType(target)) {
			const name = prop.getName();
			// Members without declarations are synthesized, for example from
			// binding patterns (`const { $x } = a`, see `_checkBinding()`).
			const foreign = this._isForeignSymbol(prop, false);
			if(!this._names.has(name) || !foreign) continue;
			source ??= this._checker.getTypeAtLocation(node);
			const own = this._checker.getPropertyOfType(source, name);
			if(own && !this._isForeignSymbol(own, false)) {
				this._unsafe.add(name);
			}
		}
	}

	/**
	 * Whether any declaration of the symbol is outside of the sources.
	 * @param unknown The result for symbols without declarations.
	 */
	private _isForeignSymbol(symbol: ts.Symbol, unknown = true): boolean {
		const decls = symbol.declarations ?? [];
		if(!decls.length) return unknown;
		return decls.some(d => this._isForeign(d));
	}

	private _checkProperty(name: string, type: ts.Type): void {
		const prop = this._checker.getPropertyOfType(type, name);
		if(prop) this._checkSymbol(name, prop);
		else this._unsafe.add(name); // `any` or unknown
	}

	private _checkSymbol(name: string, symbol: ts.Symbol): void {
		if(this._isForeignSymbol(symbol)) this._unsafe.add(name);
	}

	private _isForeign(decl: ts.Declaration): boolean {
		return !this._isSource(decl.getSourceFile().fileName);
	}
}
