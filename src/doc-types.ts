// JSON contract of core/doc.zig. Field names match the emitters there.

export type Category =
	| 'namespace'
	| 'container'
	| 'global_variable'
	| 'function'
	| 'primitive'
	| 'error_set'
	| 'global_const'
	| 'alias'
	| 'type'
	| 'type_type'
	| 'type_function'

type DeclRef = {
	name: string
	fqn: string
	file: string
	line: number
	cat: Category
}

export type DeclInfo = DeclRef & {
	sig: string
	doc?: string
	alias_cat?: Category
	alias_fqn?: string
	alias_sig?: string
	alias_doc?: string
	/** Present when the alias chain loops. */
	alias_cycle?: 'true'
	/** Receiver kind when the first parameter is the enclosing type. */
	self?: 'value' | 'ptr' | 'const_ptr'
	doctest?: string
}

export type FieldInfo = {
	name?: string
	type?: string
	default?: string
	line: number
	doc?: string
}

export type ContainerInfo = {
	kind: 'struct' | 'enum' | 'union' | 'opaque'
	file: string
	line: number
	fields: FieldInfo[]
	members: DeclInfo[]
}

export type Hop = {
	how: 'alias' | 'returns'
	text: string
	sig: string
	decl: DeclRef
}

/** One container a type function may return, depending on its arguments. */
export type Variant = {
	/** The `return` expression that yields it. */
	text: string
	kind: ContainerInfo['kind']
	file: string
	line: number
	/** Public decl and field names. */
	members: string[]
}

export type ShowResult =
	| { status: 'bad_query' }
	| { status: 'no_module'; module: string }
	| {
			/** The module exists but has no readable source (yet). */
			status: 'unavailable'
			module: string
			reason: 'generated' | 'unresolved' | 'missing_file'
			source: string
	  }
	| {
			/** Member lookup through a type function with several possible results. */
			status: 'ambiguous'
			at: number
			prefix: DeclInfo
			variants: Variant[]
	  }
	| {
			/** An alias chain loops or is too deep to follow. */
			status: 'cycle'
			at: number
			decl: DeclRef
			chain: string[]
	  }
	| {
			status: 'missing'
			at: number
			not_container: boolean
			prefix: DeclRef
			members?: string[]
			fields?: string[]
	  }
	| { status: 'field'; owner: DeclRef; field: FieldInfo }
	| {
			status: 'found'
			decl: DeclInfo
			hops: Hop[]
			target?: DeclInfo
			container?: ContainerInfo
			variants?: Variant[]
			parent?: DeclRef
	  }

/** One public decl: [fqn, category, file index, line, signature, first sentence]. */
export type IndexRow = [string, Category, number, number, string, string]

export type SymbolIndex = { files: string[]; decls: IndexRow[] }
