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

export type ShowResult =
	| { status: 'bad_query' }
	| { status: 'no_module'; module: string }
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
			parent?: DeclRef
	  }

/** One public decl: [fqn, category, file index, line, signature, first sentence]. */
export type IndexRow = [string, Category, number, number, string, string]

export type SymbolIndex = { files: string[]; decls: IndexRow[] }
