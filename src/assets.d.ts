// Text imports (`with { type: 'text' }`): Zig glue sources and init templates
// are inlined into the bundle as strings.
declare module '*.zig' {
	const text: string
	export default text
}
declare module '*.tpl' {
	const text: string
	export default text
}
declare module '*.md' {
	const text: string
	export default text
}
