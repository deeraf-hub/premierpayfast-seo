declare module "nspell" {
  interface NSpell {
    correct(word: string): boolean;
    suggest(word: string): string[];
    add(word: string): NSpell;
    dictionary(dic: Uint8Array | string): NSpell;
  }
  function nspell(dictionary: { aff: Uint8Array | string; dic?: Uint8Array | string }): NSpell;
  export default nspell;
}

declare module "dictionary-en-gb" {
  const dictionary: { aff: Uint8Array; dic: Uint8Array };
  export default dictionary;
}
