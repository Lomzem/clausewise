export type Tier = 'must' | 'tracked';

export type GoldenEntry = {
  readonly id: string;
  readonly tier: Tier;
  readonly text: string;
  readonly expected: string;
  readonly maxChars?: number;
  readonly source?: string;
};

export const defaultMaxChars = 1000;

const layout = (strings: TemplateStringsArray): string =>
  strings.join('').replace(/^\n/u, '').replace(/\n$/u, '');

export const golden: readonly GoldenEntry[] = [
  {
    id: 'sentences-start-at-depth-zero',
    tier: 'must',
    text: 'The sun rose. The birds sang. Nobody woke.',
    expected: layout`
The sun rose.
The birds sang.
Nobody woke.
`
  },
  {
    id: 'abbreviations-do-not-end-sentences',
    tier: 'must',
    text: 'Dr. Smith met Mr. Jones in the U.S. last year. They talked.',
    expected: layout`
Dr. Smith met Mr. Jones in the U.S. last year.
They talked.
`
  },
  {
    id: 'no-ends-a-sentence-unless-a-number-follows',
    tier: 'must',
    text: 'He said no. Then he left. See No. 5 and nos. 6 and 7.',
    expected: layout`
He said no.
Then he left.
See No. 5 and nos. 6 and 7.
`
  },
  {
    id: 'lowercase-word-after-a-plain-period-starts-a-sentence',
    tier: 'must',
    text: 'The store closed. eBay is still open. We met at 5 p.m. and talked.',
    expected: layout`
The store closed.
eBay is still open.
We met at 5 p.m. and talked.
`
  },
  {
    id: 'business-and-unit-abbreviations',
    tier: 'must',
    text: 'She works at Acme Corp. and likes it. The box weighs 3 lbs. and fits.',
    expected: layout`
She works at Acme Corp. and likes it.
The box weighs 3 lbs. and fits.
`
  },
  {
    id: 'abbreviation-before-a-number',
    tier: 'must',
    text: 'He was born on Jan. 5, 1900, in Ohio. See Fig. 3 for the map.',
    expected: layout`
He was born on Jan. 5, 1900, in Ohio.
See Fig. 3 for the map.
`
  },
  {
    id: 'title-abbreviations-before-a-name',
    tier: 'must',
    text: 'Sen. Smith spoke. Pres. Lincoln listened. Rep. Jones and Gov. Brown voted.',
    expected: layout`
Sen. Smith spoke.
Pres. Lincoln listened.
Rep. Jones and Gov. Brown voted.
`
  },
  {
    id: 'period-between-words-ends-no-sentence',
    tier: 'must',
    text: 'Node.js uses JavaScript. Use report.pdf for the latest draft.',
    expected: layout`
Node.js uses JavaScript.
Use report.pdf for the latest draft.
`
  },
  {
    id: 'abbreviation-inside-parentheses',
    tier: 'must',
    text: 'Bring a fruit (e.g. an apple) to class. Then rest.',
    expected: layout`
Bring a fruit
  (e.g. an apple)
to class.
Then rest.
`
  },
  {
    id: 'question-with-relative-clause',
    tier: 'must',
    text: 'Who is at the door? Is it the man who called yesterday?',
    expected: layout`
Who is at the door?
Is it the man
  who called yesterday?
`
  },
  {
    id: 'embedded-and-direct-questions-do-not-break',
    tier: 'must',
    text: 'I wonder who left the door open. Which road should we take?',
    expected: layout`
I wonder who left the door open.
Which road should we take?
`
  },
  {
    id: 'numbers-and-exclamations',
    tier: 'must',
    text: 'We won 3 to 2! The crowd of 45,000 cheered for 10.5 minutes.',
    expected: layout`
We won 3 to 2!
The crowd of 45,000 cheered for 10.5 minutes.
`
  },
  {
    id: 'subordinate-because',
    tier: 'must',
    text: 'We stayed inside because it was raining.',
    expected: layout`
We stayed inside
  because it was raining.
`
  },
  {
    id: 'because-of-is-a-preposition',
    tier: 'must',
    text: 'We stayed home because of the rain. Because of the rain, we stayed home.',
    expected: layout`
We stayed home because of the rain.
Because of the rain, we stayed home.
`
  },
  {
    id: 'and-because-of-opens-no-clause',
    tier: 'must',
    text: 'I stayed home because of the rain, and because of the cold.',
    expected: layout`
I stayed home because of the rain, and because of the cold.
`
  },
  {
    id: 'subordinate-fronted-although',
    tier: 'must',
    text: 'Although the road was icy, we drove to town.',
    expected: layout`
Although the road was icy,
we drove to town.
`
  },
  {
    id: 'subordinate-even-though-after-comma',
    tier: 'must',
    text: 'She smiled, even though she was tired.',
    expected: layout`
She smiled,
  even though she was tired.
`
  },
  {
    id: 'subordinate-so-that',
    tier: 'must',
    text: 'He spoke slowly so that everyone could follow.',
    expected: layout`
He spoke slowly
  so that everyone could follow.
`
  },
  {
    id: 'subordinate-until-then-unless',
    tier: 'must',
    text: 'I will wait here until you return, unless the train is late.',
    expected: layout`
I will wait here
  until you return,
  unless the train is late.
`
  },
  {
    id: 'subordinate-whereas',
    tier: 'must',
    text: 'Cats sleep all day, whereas dogs need long walks.',
    expected: layout`
Cats sleep all day,
  whereas dogs need long walks.
`
  },
  {
    id: 'since-as-preposition-and-subordinator',
    tier: 'must',
    text: 'We have lived here since 1990. Since you asked, I will tell you.',
    expected: layout`
We have lived here since 1990.
Since you asked,
I will tell you.
`
  },
  {
    id: 'after-as-preposition-before-as-subordinator',
    tier: 'must',
    text: 'After dinner we walked home before the storm began.',
    expected: layout`
After dinner we walked home
  before the storm began.
`
  },
  {
    id: 'subordinate-if',
    tier: 'must',
    text: 'You can stay if you are quiet.',
    expected: layout`
You can stay
  if you are quiet.
`
  },
  {
    id: 'subordinate-fronted-while',
    tier: 'must',
    text: 'While Anna cooked, Ben set the table.',
    expected: layout`
While Anna cooked,
Ben set the table.
`
  },
  {
    id: 'when-as-question-and-subordinator',
    tier: 'tracked',
    text: 'When will the train arrive? Call me when it arrives.',
    expected: layout`
When will the train arrive?
Call me
  when it arrives.
`
  },
  {
    id: 'relative-who-center-embedded',
    tier: 'must',
    text: 'The man who lives next door is a doctor.',
    expected: layout`
The man
  who lives next door
is a doctor.
`
  },
  {
    id: 'relative-which-nonrestrictive',
    tier: 'must',
    text: 'My car, which is very old, still runs well.',
    expected: layout`
My car,
  which is very old,
still runs well.
`
  },
  {
    id: 'relative-whose',
    tier: 'must',
    text: 'I met a writer whose books sell well.',
    expected: layout`
I met a writer
  whose books sell well.
`
  },
  {
    id: 'relative-whom-after-preposition',
    tier: 'must',
    text: 'This is the friend with whom I traveled.',
    expected: layout`
This is the friend
  with whom I traveled.
`
  },
  {
    id: 'that-as-relative-pronoun',
    tier: 'must',
    text: 'The book that I borrowed was excellent.',
    expected: layout`
The book
  that I borrowed
was excellent.
`
  },
  {
    id: 'that-as-complementizer',
    tier: 'must',
    text: 'She said that the train was late.',
    expected: layout`
She said that the train was late.
`
  },
  {
    id: 'that-as-determiner',
    tier: 'must',
    text: 'I want that blue coat.',
    expected: layout`
I want that blue coat.
`
  },
  {
    id: 'that-as-demonstrative-pronoun',
    tier: 'must',
    text: 'That is what I meant.',
    expected: layout`
That is what I meant.
`
  },
  {
    id: 'that-complementizer-then-relative',
    tier: 'must',
    text: 'He knew that the house that his father built was safe.',
    expected: layout`
He knew that the house
  that his father built
was safe.
`
  },
  {
    id: 'that-after-content-noun',
    tier: 'tracked',
    text: 'The fact that he lied surprised nobody.',
    expected: layout`
The fact that he lied surprised nobody.
`
  },
  {
    id: 'that-after-pronoun-antecedent',
    tier: 'tracked',
    text: 'Those that remain will be rewarded.',
    expected: layout`
Those
  that remain
will be rewarded.
`
  },
  {
    id: 'center-embedded-twice',
    tier: 'tracked',
    text: 'The rat that the cat that the dog chased killed ate the malt.',
    expected: layout`
The rat
  that the cat
    that the dog chased
  killed
ate the malt.
`
  },
  {
    id: 'center-embedded-object-relative',
    tier: 'must',
    text: 'The senator who the reporter criticized resigned.',
    expected: layout`
The senator
  who the reporter criticized
resigned.
`
  },
  {
    id: 'coordinate-and-after-comma-only',
    tier: 'must',
    text: 'I came and I left. The lights went out, and the room fell silent.',
    expected: layout`
I came and I left.
The lights went out,
and the room fell silent.
`
  },
  {
    id: 'coordinator-joins-a-fronted-subordinate',
    tier: 'must',
    text: 'I came, and when it rained, I left.',
    expected: layout`
I came,
and when it rained,
I left.
`
  },
  {
    id: 'coordinated-subordinate-clauses-are-siblings',
    tier: 'must',
    text: 'She left because she was tired, and because she was hungry.',
    expected: layout`
She left
  because she was tired,
  and because she was hungry.
`
  },
  {
    id: 'fronted-subordinate-siblings-stay-at-depth-zero',
    tier: 'must',
    text: 'If he comes, if she comes, and if they call, we will go.',
    expected: layout`
If he comes,
if she comes,
and if they call,
we will go.
`
  },
  {
    id: 'sentence-initial-coordinator-joins-a-fronted-subordinate',
    tier: 'must',
    text: 'And when he speaks of her, it is always kindly.',
    expected: layout`
And when he speaks of her,
it is always kindly.
`
  },
  {
    id: 'coordinated-prepositional-phrase-is-not-a-clause',
    tier: 'must',
    text: 'I stayed after lunch, and after dinner.',
    expected: layout`
I stayed after lunch, and after dinner.
`
  },
  {
    id: 'coordinate-but',
    tier: 'must',
    text: 'I called him twice, but he never answered.',
    expected: layout`
I called him twice,
but he never answered.
`
  },
  {
    id: 'coordinate-semicolon-however',
    tier: 'must',
    text: 'The plan was simple; however, nobody followed it.',
    expected: layout`
The plan was simple;
however, nobody followed it.
`
  },
  {
    id: 'coordinate-semicolon',
    tier: 'must',
    text: 'Some guests stayed; others left early.',
    expected: layout`
Some guests stayed;
others left early.
`
  },
  {
    id: 'coordinate-without-conjunction',
    tier: 'tracked',
    text: 'He came, he saw, and he conquered.',
    expected: layout`
He came,
he saw,
and he conquered.
`
  },
  {
    id: 'coordinate-clause-with-compound-subject',
    tier: 'tracked',
    text: 'I cooked, and my wife and son cleaned.',
    expected: layout`
I cooked,
and my wife and son cleaned.
`
  },
  {
    id: 'coordinate-clause-with-compound-noun-phrase-subject',
    tier: 'tracked',
    text: 'We waited, but the bus and the train were late.',
    expected: layout`
We waited,
but the bus and the train were late.
`
  },
  {
    id: 'list-of-bare-nouns',
    tier: 'must',
    text: 'We bought apples, pears, and plums at the market.',
    expected: layout`
We bought apples, pears, and plums at the market.
`
  },
  {
    id: 'list-of-noun-phrases-is-not-apposition',
    tier: 'must',
    text: 'She packed a map, a lamp, and a knife.',
    expected: layout`
She packed a map, a lamp, and a knife.
`
  },
  {
    id: 'list-commas-keep-a-relative-clause-open',
    tier: 'must',
    text: 'My brother, who owns a cat, a dog, and a parrot, moved.',
    expected: layout`
My brother,
  who owns a cat, a dog, and a parrot,
moved.
`
  },
  {
    id: 'and-after-a-clause-is-not-a-list-joiner',
    tier: 'must',
    text: 'She waited until the door opened, and a tall man, pale and thin, walked in.',
    expected: layout`
She waited
  until the door opened,
and a tall man, pale and thin, walked in.
`
  },
  {
    id: 'relative-clause-after-one',
    tier: 'must',
    text: 'The old one, which had failed, was replaced. We kept the new one, which works.',
    expected: layout`
The old one,
  which had failed,
was replaced.
We kept the new one,
  which works.
`
  },
  {
    id: 'appositive-proper-name',
    tier: 'must',
    text: 'My brother, Tom, lives here.',
    expected: layout`
My brother,
  Tom,
lives here.
`
  },
  {
    id: 'appositive-before-a-prepositional-phrase',
    tier: 'must',
    text: 'I met John, the baker, at noon.',
    expected: layout`
I met John,
  the baker,
at noon.
`
  },
  {
    id: 'list-after-a-verb-is-not-an-appositive',
    tier: 'must',
    text: 'She packed her books, her pens and her pencils, then left.',
    expected: layout`
She packed her books, her pens and her pencils, then left.
`
  },
  {
    id: 'longer-list-after-a-verb-is-not-an-appositive',
    tier: 'must',
    text: 'She packed her books, her notes, her pens and her pencils, then left.',
    expected: layout`
She packed her books, her notes, her pens and her pencils, then left.
`
  },
  {
    id: 'appositive-with-and-before-a-predicate',
    tier: 'must',
    text: 'My sister, a doctor and a nurse, moved.',
    expected: layout`
My sister,
  a doctor and a nurse,
moved.
`
  },
  {
    id: 'appositive',
    tier: 'must',
    text: 'My brother, a doctor in Boston, visits every summer.',
    expected: layout`
My brother,
  a doctor in Boston,
visits every summer.
`
  },
  {
    id: 'parenthetical-however',
    tier: 'must',
    text: 'The answer, however, was wrong.',
    expected: layout`
The answer,
  however,
was wrong.
`
  },
  {
    id: 'parenthetical-of-course',
    tier: 'must',
    text: 'It was, of course, too late.',
    expected: layout`
It was,
  of course,
too late.
`
  },
  {
    id: 'em-dash-pair-unspaced',
    tier: 'must',
    text: 'The old house—built in 1850—still stands.',
    expected: layout`
The old house
  —built in 1850—
still stands.
`
  },
  {
    id: 'em-dash-single-spaced',
    tier: 'must',
    text: 'He had one goal — to win the race.',
    expected: layout`
He had one goal
  — to win the race.
`
  },
  {
    id: 'double-hyphen-dashes',
    tier: 'tracked',
    text: 'I knew it--everyone knew it--but I said nothing.',
    expected: layout`
I knew it
  --everyone knew it--
but I said nothing.
`
  },
  {
    id: 'parentheses-around-relative-clause',
    tier: 'must',
    text: 'The museum (which opened in 2001) attracts many visitors.',
    expected: layout`
The museum
  (which opened in 2001)
attracts many visitors.
`
  },
  {
    id: 'quotation-with-attribution',
    tier: 'must',
    text: '"I am tired," she said, "and I want to go home."',
    expected: layout`
"I am tired," she said,
"and I want to go home."
`
  },
  {
    id: 'dialogue',
    tier: 'must',
    text: '“Where are you going?” asked Tom. “Home,” I said.',
    expected: layout`
“Where are you going?” asked Tom.
“Home,” I said.
`
  },
  {
    id: 'pd-doyle-you-see',
    tier: 'tracked',
    source:
      'Arthur Conan Doyle, A Scandal in Bohemia (1891), https://www.gutenberg.org/ebooks/1661',
    text: '“You see, but you do not observe.”',
    expected: layout`
“You see,
but you do not observe.”
`
  },
  {
    id: 'url-stays-whole',
    tier: 'must',
    text: 'Read the guide at https://example.com/docs?id=1 before you start.',
    expected: layout`
Read the guide at https://example.com/docs?id=1
  before you start.
`
  },
  {
    id: 'unicode-names',
    tier: 'must',
    text: 'Zoë and José visited Kraków, which was beautiful.',
    expected: layout`
Zoë and José visited Kraków,
  which was beautiful.
`
  },
  {
    id: 'fronted-clause-then-nonrestrictive-relative',
    tier: 'tracked',
    text: 'When I arrived, John, who was tall, greeted me.',
    expected: layout`
When I arrived,
John,
  who was tall,
greeted me.
`
  },
  {
    id: 'depth-caps-at-three',
    tier: 'tracked',
    text: 'This is the dog that chased the cat that killed the rat that ate the malt that lay in the house.',
    expected: layout`
This is the dog
  that chased the cat
    that killed the rat
      that ate the malt
      that lay in the house.
`
  },
  {
    id: 'depth-caps-at-three-in-a-relative-chain',
    tier: 'must',
    text: 'She owns the house that stands on the hill that overlooks the town that sits beside the river that floods every spring.',
    expected: layout`
She owns the house
  that stands on the hill
    that overlooks the town
      that sits beside the river
      that floods every spring.
`
  },
  {
    id: 'wrap-at-latest-phrase-boundary',
    tier: 'must',
    maxChars: 40,
    text: 'The quick brown fox jumped over the lazy dog in the garden behind the old house.',
    expected: layout`
The quick brown fox jumped
  over the lazy dog in the garden
  behind the old house.
`
  },
  {
    id: 'wrap-phrase-boundary-needs-a-half-full-head',
    tier: 'must',
    maxChars: 20,
    text: 'It was a very long sentence about nothing in particular.',
    expected: layout`
It was a very long
  sentence about
  nothing in
  particular.
`
  },
  {
    id: 'wrap-keeps-long-word-whole',
    tier: 'must',
    maxChars: 10,
    text: 'Antidisestablishmentarianism is long.',
    expected: layout`
Antidisestablishmentarianism
  is long.
`
  },
  {
    id: 'wrap-long-sentence-without-punctuation',
    tier: 'tracked',
    maxChars: 30,
    text: 'we walked and walked for hours without stopping because the road kept going on and on',
    expected: layout`
we walked and walked for hours
  without stopping
  because the road kept
    going on and on
`
  },
  {
    id: 'legal-indemnity-clause',
    tier: 'tracked',
    maxChars: 60,
    text: 'Notwithstanding any other provision of this Agreement, the Licensee shall indemnify the Licensor against all claims that arise from the use of the Software, provided that the Licensor notifies the Licensee in writing within thirty days after the claim is made, and the Licensee shall have sole control of the defense of any such claim unless the Licensor elects to retain its own counsel at its own expense.',
    expected: layout`
Notwithstanding any other provision of this Agreement,
  the Licensee shall indemnify the Licensor
  against all claims
  that arise from the use of the Software,
provided that the Licensor notifies the Licensee in writing
  within thirty days
  after the claim is made,
and the Licensee shall have sole control of the defense
  of any such claim
  unless the Licensor elects to retain its own counsel
    at its own expense.
`
  },
  {
    id: 'academic-sleep-study',
    tier: 'tracked',
    text: 'Although previous studies have suggested that sleep deprivation impairs memory consolidation, the mechanisms that underlie this effect remain poorly understood, and researchers who have attempted to isolate them have reported results that are often contradictory, which suggests that methodological differences, such as the timing of testing and the duration of deprivation, may account for much of the variation that is observed across laboratories.',
    expected: layout`
Although previous studies have suggested that sleep deprivation impairs memory consolidation,
the mechanisms
  that underlie this effect
remain poorly understood,
and researchers
  who have attempted to isolate them
have reported results
  that are often contradictory,
  which suggests that methodological differences,
    such as the timing of testing and the duration of deprivation,
  may account for much of the variation
    that is observed across laboratories.
`
  },
  {
    id: 'pd-austen-truth-universally-acknowledged',
    tier: 'tracked',
    source:
      'Jane Austen, Pride and Prejudice (1813), https://www.gutenberg.org/ebooks/1342',
    text: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
    expected: layout`
It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.
`
  },
  {
    id: 'pd-melville-some-years-ago',
    tier: 'tracked',
    source:
      'Herman Melville, Moby-Dick (1851), https://www.gutenberg.org/ebooks/2701',
    text: 'Some years ago—never mind how long precisely—having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world.',
    expected: layout`
Some years ago
  —never mind how long precisely—
having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world.
`
  },
  {
    id: 'pd-lincoln-four-score',
    tier: 'tracked',
    source:
      'Abraham Lincoln, Gettysburg Address (1863), https://www.gutenberg.org/ebooks/4',
    text: 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.',
    expected: layout`
Four score and seven years ago our fathers brought forth on this continent,
  a new nation,
conceived in Liberty, and dedicated to the proposition that all men are created equal.
`
  },
  {
    id: 'pd-dickens-best-of-times',
    tier: 'tracked',
    source:
      'Charles Dickens, A Tale of Two Cities (1859), https://www.gutenberg.org/ebooks/98',
    text: 'It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness.',
    expected: layout`
It was the best of times,
it was the worst of times,
it was the age of wisdom,
it was the age of foolishness.
`
  },
  {
    id: 'pd-doyle-reasoning-machine',
    tier: 'tracked',
    source:
      'Arthur Conan Doyle, A Scandal in Bohemia (1891), https://www.gutenberg.org/ebooks/1661',
    text: 'He was, I take it, the most perfect reasoning and observing machine that the world has seen, but as a lover he would have placed himself in a false position.',
    expected: layout`
He was,
  I take it,
the most perfect reasoning and observing machine
  that the world has seen,
but as a lover he would have placed himself in a false position.
`
  },
  {
    id: 'pd-doyle-all-emotions',
    tier: 'tracked',
    source:
      'Arthur Conan Doyle, A Scandal in Bohemia (1891), https://www.gutenberg.org/ebooks/1661',
    text: 'All emotions, and that one particularly, were abhorrent to his cold, precise but admirably balanced mind.',
    expected: layout`
All emotions,
  and that one particularly,
were abhorrent to his cold, precise but admirably balanced mind.
`
  },
  {
    id: 'pd-doyle-not-that',
    tier: 'tracked',
    source:
      'Arthur Conan Doyle, A Scandal in Bohemia (1891), https://www.gutenberg.org/ebooks/1661',
    text: 'It was not that he felt any emotion akin to love for Irene Adler.',
    expected: layout`
It was not that he felt any emotion akin to love for Irene Adler.
`
  }
];
