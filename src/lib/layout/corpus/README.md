# Golden layout corpus

`golden.ts` holds sentences with hand-written expected layouts. Each expected layout was written from the rules below, before the engine produced output for it, and it states the correct reading of the sentence, not what the engine happens to do. `must` entries have to match exactly in the fast lane. `tracked` entries count toward the exact-match rate that `bun run layout:report` prints. The fast lane also fails when fewer entries match than `matchedAtLeast` in `golden.test.ts`; raise it when a fix makes more entries match.

An expected layout shows one line per row, indented two spaces per depth level. A line keeps the spacing of the source text.

## Rules as applied

1. Lossless: the tokens, with their recorded spacing, rebuild the input after whitespace normalization.
2. Each sentence starts a new line at depth 0. A period directly followed by a word, with no space between, never ends a sentence ("Node.js"). Otherwise a period after an ordinary word always ends a sentence. After an abbreviation, a `?`, a `!`, or a closing quote or bracket, a sentence ends only when the next word starts with a capital letter or a digit. "No." and "nos." are abbreviations only before a number. A subordinate clause at the very start of a sentence therefore stays at depth 0, and the main clause after its comma starts a new line at depth 0.
3. A subordinate clause (although, because, when, if, while, since, unless, after, before, until, so that, even though, whereas) or a relative clause (which, who, whom, whose, relative "that") starts a new line one level deeper than the clause it modifies. A preposition that governs the relative pronoun ("with whom") starts the relative line. "that" after a verb, an adjective, or a content noun such as "fact" is a complementizer and does not break. after, before, since, and until open a clause only when a subject and a verb follow; otherwise they are prepositions. "because of" is a preposition and opens no clause, also after a coordinator.
4. A coordinate clause after a comma or semicolon starts a new line at the depth of its sibling. The coordinator stays on the row of the clause it introduces, also when a subordinate clause follows it ("and when it rained,"). A subordinate clause after a comma that closed another subordinate clause, with or without a coordinator, is that clause's sibling: it takes the same depth, so fronted siblings stay at depth 0. A semicolon always starts a new line. "and" without a comma does not break, and a list of noun phrases or a prepositional phrase ("and after dinner") is not a clause.
5. A parenthetical or appositive set off by commas, parentheses, or dashes goes one level deeper. An appositive after a noun starts with a determiner or is a proper name, and it has no verb. An opening parenthesis or dash starts the parenthetical line; the closing one ends it. After a nested clause or parenthetical ends, the rest of the outer clause resumes on a new line at the outer depth. A comma that opens a nested phrase (a relative pronoun after a noun, an appositive, or an interjection) keeps the outer clause open, and the comma that closes a comma-delimited phrase closes only that phrase. A comma inside a list (a run of verbless items that ends with "and" or "or") closes nothing. An "and" or "or" right after a comma joins a list only when the phrase before that comma has no verb. An appositive between two commas and before a verb is set off even when it contains "and" or "or".
6. Each depth level indents a line by `indentWidth` characters (default 2). A line's width is `maxChars` less its indentation, but never less than 12 or `maxChars`, whichever is smaller. A line whose text is longer than its width breaks at the best boundary that keeps the head within that width ("half of `maxChars`" below means half of that width): the latest comma, semicolon, or colon boundary whose head fills at least half of `maxChars`; otherwise the latest phrase boundary whose head has at least two words or fills half of `maxChars`; a phrase boundary is before a preposition, a conjunction, or the first verb of a verb group (unless a preposition, conjunction, or determiner precedes that verb), or after a comma; otherwise the latest fitting space; otherwise after the first word. A line never starts with closing punctuation. The remainder goes one level deeper, and further continuation lines of the same line stay at that depth.
7. Depth caps at 3.

Entries without `maxChars` use `defaultMaxChars`, which is long enough that only the clause rules apply.

## Known weaknesses

- A coordinate clause whose subject joins two noun phrases with "and" or "or" ("I cooked, and my wife and son cleaned.") stays on the row of its sibling. The coordinator starts a row only when a single noun phrase and then a verb follow it.
- A subject list with a serial comma ("Holmes, Watson, and Lestrade entered the room.") breaks before its last item, because that item's phrase holds the predicate.
- A coordinate clause whose subject is interrupted by an appositive or "too" ("He opened the door, and the dog, a large spaniel, ran out.") stays on the row of its sibling.
- A single capital letter with a period reads as an initial, so a sentence that ends in a label ("Choose plan B. Then call.") does not split.
- A time word that is the subject ("Tomorrow is a holiday.") is colored as an adverb.
- A relative clause that opens with a preposition inside a comma-set subordinate clause ("We stayed because Alice, with whom Bob worked, was ill.") closes the subordinate clause at the comma.

## Public-domain sources

Entries with a `source` field quote public-domain texts from Project Gutenberg. `chapter-scandal-in-bohemia.txt` is the full first story of _The Adventures of Sherlock Holmes_ by Arthur Conan Doyle (1892), from https://www.gutenberg.org/ebooks/1661 (file `1661-0.txt`, lines 54-1133, carriage returns removed).
