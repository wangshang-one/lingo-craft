declare module 'kuromoji' {
  interface Token {
    surface_form: string
    basic_form: string
    reading?: string
    pos: string
    pos_detail_1: string
    word_type: string
  }
  interface Tokenizer {
    tokenize(text: string): Token[]
  }
  export function builder(options: { dicPath: string }): {
    build(callback: (error: Error | null, tokenizer: Tokenizer) => void): void
  }
}
