# Golden layout corpus

`golden.ts` holds sentences with hand-written expected layouts. Each expected layout was written from the rules below, before the engine produced output for it, and it states the correct reading of the sentence, not what the engine happens to do. `must` entries have to match exactly in the fast lane. `tracked` entries count toward the exact-match rate that `bun run layout:report` prints.

An expected layout shows one line per row, indented two spaces per depth level. A line keeps the spacing of the source text.

## Rules as applied

1. Lossless: the tokens, with their recorded spacing, rebuild the input after whitespace normalization.
2. Each sentence starts a new line at depth 0. A period after an ordinary word always ends a sentence. After an abbreviation, a `?`, a `!`, or a closing quote or bracket, a sentence ends only when the next word starts with a capital letter or a digit. "No." and "nos." are abbreviations only before a number. A subordinate clause at the very start of a sentence therefore stays at depth 0, and the main clause after its comma starts a new line at depth 0.
3. A subordinate clause (although, because, when, if, while, since, unless, after, before, until, so that, even though, whereas) or a relative clause (which, who, whom, whose, relative "that") starts a new line one level deeper than the clause it modifies. A preposition that governs the relative pronoun ("with whom") starts the relative line. "that" after a verb, an adjective, or a content noun such as "fact" is a complementizer and does not break. after, before, since, and until open a clause only when a subject and a verb follow; otherwise they are prepositions. "because of" is a preposition and opens no clause.
4. A coordinate clause after a comma or semicolon starts a new line at the depth of its sibling. The coordinator stays on the row of the clause it introduces, also when a subordinate clause follows it ("and when it rained,"). A subordinate clause after a comma that closed another subordinate clause, with or without a coordinator, is that clause's sibling: it takes the same depth, so fronted siblings stay at depth 0. A semicolon always starts a new line. "and" without a comma does not break, and a list of noun phrases or a prepositional phrase ("and after dinner") is not a clause.
5. A parenthetical or appositive set off by commas, parentheses, or dashes goes one level deeper. An opening parenthesis or dash starts the parenthetical line; the closing one ends it. After a nested clause or parenthetical ends, the rest of the outer clause resumes on a new line at the outer depth. A comma that opens a nested phrase (a relative pronoun after a noun, an appositive, or an interjection) keeps the outer clause open, and the comma that closes a comma-delimited phrase closes only that phrase.
6. A line whose text (without indentation) is longer than `maxChars` breaks at the best boundary that keeps the head within `maxChars`: the latest comma, semicolon, or colon boundary whose head fills at least half of `maxChars`; otherwise the latest phrase boundary whose head has at least two words or fills half of `maxChars`; a phrase boundary is before a preposition, a conjunction, or the first verb of a verb group (unless a preposition, conjunction, or determiner precedes that verb), or after a comma; otherwise the latest fitting space; otherwise after the first word. A line never starts with closing punctuation. The remainder goes one level deeper, and further continuation lines of the same line stay at that depth.
7. Depth caps at 3.

Entries without `maxChars` use `defaultMaxChars`, which is long enough that only the clause rules apply.

## Public-domain sources

Entries with a `source` field quote public-domain texts from Project Gutenberg. `chapter-scandal-in-bohemia.txt` is the full first story of _The Adventures of Sherlock Holmes_ by Arthur Conan Doyle (1892), from https://www.gutenberg.org/ebooks/1661 (file `1661-0.txt`, lines 54-1133, carriage returns removed).
