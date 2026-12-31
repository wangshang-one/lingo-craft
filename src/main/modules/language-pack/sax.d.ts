// sax 1.6.1 ships no type definitions. This declares only what jmdict.ts uses.
declare module 'sax' {
  interface SAXOptions {
    strictEntities?: boolean
  }
  interface Tag {
    name: string
    attributes: Record<string, string>
  }
  interface SAXParser {
    ENTITIES: Record<string, string>
    onerror: (error: Error) => void
    ondoctype: (doctype: string) => void
    oncomment: (comment: string) => void
    onopentag: (tag: Tag) => void
    ontext: (text: string) => void
    oncdata: (text: string) => void
    onclosetag: (name: string) => void
    write(chunk: string): SAXParser
    close(): SAXParser
  }
  function parser(strict: boolean, options?: SAXOptions): SAXParser
  const sax: { parser: typeof parser }
  export default sax
  export type { SAXOptions, SAXParser, Tag }
}
