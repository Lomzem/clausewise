import { describe, expect, it } from 'bun:test';
import { layoutParagraph, type Cue } from './index.ts';

const layOut = (text: string) => {
  const tokens = layoutParagraph(text, { maxChars: 1000 }).flatMap(
    (line) => line.tokens
  );
  const cueOf = (word: string): Cue | undefined => {
    const found = tokens.find((token) => token.text === word);
    expect(found, `token "${word}" in "${text}"`).toBeDefined();
    return found!.cue;
  };
  return { tokens, cueOf };
};

describe('sparse cues', () => {
  it('leaves ordinary prose words uncolored', () => {
    const { tokens, cueOf } = layOut('The quiet cat slept on the warm rug.');
    for (const word of [
      'The',
      'quiet',
      'cat',
      'slept',
      'on',
      'the',
      'warm',
      'rug'
    ])
      expect(cueOf(word), word).toBeUndefined();
    expect(tokens.at(-1)).toMatchObject({ text: '.', cue: 'punctuation' });
  });

  it('marks clause connectors and transition adverbs, not infinitive to or prepositional since', () => {
    const { cueOf } = layOut(
      'He stayed home because the train was late; however, he waited since 1990. She wanted to leave and rest.'
    );
    expect(cueOf('because')).toBe('connector');
    expect(cueOf('however')).toBe('connector');
    expect(cueOf('and')).toBe('connector');
    expect(cueOf('to')).toBeUndefined();
    expect(cueOf('since')).toBeUndefined();
  });

  it('marks negations and digit-bearing numbers, not spelled-out number words', () => {
    const { cueOf } = layOut(
      'She never bought one ticket for $3.50 when 120 seats were not free.'
    );
    expect(cueOf('never')).toBe('negation');
    expect(cueOf('not')).toBe('negation');
    expect(cueOf('$3.50')).toBe('number');
    expect(cueOf('120')).toBe('number');
    expect(cueOf('one')).toBeUndefined();
  });

  it('marks proper names and acronyms, skips all-caps sentences, Roman numerals, and lowercase or single-letter abbreviations', () => {
    const prose = layOut(
      'Holmes sent the PDF from Prague to the U.S.A. for ADHD research.'
    );
    expect(prose.cueOf('Holmes')).toBe('name');
    expect(prose.cueOf('Prague')).toBe('name');
    expect(prose.cueOf('PDF')).toBe('acronym');
    expect(prose.cueOf('U.S.A.')).toBe('acronym');
    expect(prose.cueOf('ADHD')).toBe('acronym');

    const shout = layOut('A SCANDAL IN BOHEMIA TODAY.');
    expect(shout.cueOf('SCANDAL')).toBeUndefined();
    expect(shout.cueOf('BOHEMIA')).toBeUndefined();

    const romans = layOut('Read chapters II. III. and IV. today.');
    expect(romans.cueOf('II')).toBeUndefined();
    expect(romans.cueOf('III')).toBeUndefined();
    expect(romans.cueOf('IV')).toBeUndefined();

    const abbrevs = layOut(
      'Choose plan A and B from Co. notes, e.g. tea, i.e. warm.'
    );
    expect(abbrevs.cueOf('e.g.')).toBeUndefined();
    expect(abbrevs.cueOf('i.e.')).toBeUndefined();
    expect(abbrevs.cueOf('Co.')).toBeUndefined();
    expect(abbrevs.cueOf('A')).toBeUndefined();
    expect(abbrevs.cueOf('B')).toBeUndefined();
  });

  it('marks short inline quotes, and skips spoken dialogue, unmatched quotes, and measurement marks', () => {
    const inline = layOut('Clauses with "because" or “the woman” stand out.');
    expect(inline.cueOf('because')).toBe('quote');
    expect(inline.cueOf('woman')).toBe('quote');
    expect(inline.cueOf('or')).toBe('connector');

    const dashed = layOut('He yelled—"stop"—at the door.');
    expect(dashed.cueOf('stop')).toBe('quote');
    expect(dashed.cueOf('yelled')).toBeUndefined();

    const dialogue = layOut(
      '“You see Holmes, but you do not observe the 120 steps on the stairs today.”'
    );
    expect(dialogue.cueOf('but')).toBe('connector');
    expect(dialogue.cueOf('not')).toBe('negation');
    expect(dialogue.cueOf('120')).toBe('number');
    expect(dialogue.cueOf('Holmes')).toBe('name');

    const shortDialogue = layOut('“Wedlock suits you,” said Holmes.');
    expect(shortDialogue.cueOf('Wedlock')).toBeUndefined();
    expect(shortDialogue.cueOf('suits')).toBeUndefined();
    expect(shortDialogue.cueOf('Holmes')).toBe('name');

    const questionDialogue = layOut('“Is this the 2nd time?” asked Holmes.');
    expect(questionDialogue.cueOf('time')).toBeUndefined();
    expect(questionDialogue.cueOf('2nd')).toBe('number');
    expect(questionDialogue.cueOf('Holmes')).toBe('name');

    const unmatched = layOut('She wrote "Holmes never arrived home.');
    expect(unmatched.cueOf('"')).toBe('punctuation');
    expect(unmatched.cueOf('Holmes')).toBe('name');
    expect(unmatched.cueOf('never')).toBe('negation');
    expect(unmatched.cueOf('arrived')).toBeUndefined();

    const measurement = layOut(
      'The 12" board and 6" trim never warped in Prague.'
    );
    expect(measurement.cueOf('12')).toBe('number');
    expect(measurement.cueOf('"')).toBe('punctuation');
    expect(measurement.cueOf('board')).toBeUndefined();
    expect(measurement.cueOf('and')).toBe('connector');
    expect(measurement.cueOf('6')).toBe('number');
    expect(measurement.cueOf('trim')).toBeUndefined();
    expect(measurement.cueOf('never')).toBe('negation');
    expect(measurement.cueOf('Prague')).toBe('name');
  });

  it('marks balanced parenthetical asides across sentences, preserves negation, and ignores unmatched parentheses', () => {
    const balanced = layOut(
      'Important words (keywords, names, 120) stand out.'
    );
    expect(balanced.cueOf('(')).toBe('aside');
    expect(balanced.cueOf('keywords')).toBe('aside');
    expect(balanced.cueOf('120')).toBe('aside');
    expect(balanced.cueOf(')')).toBe('aside');
    expect(balanced.cueOf('stand')).toBeUndefined();

    const negatedAside = layOut('He said (and he did not mean it).');
    expect(negatedAside.cueOf('(')).toBe('aside');
    expect(negatedAside.cueOf('and')).toBe('aside');
    expect(negatedAside.cueOf('did')).toBe('aside');
    expect(negatedAside.cueOf('not')).toBe('negation');
    expect(negatedAside.cueOf('mean')).toBe('aside');
    expect(negatedAside.cueOf(')')).toBe('aside');

    const multiSentence = layOut(
      'He waited (it was late. She knew the truth) beside the door.'
    );
    expect(multiSentence.cueOf('waited')).toBeUndefined();
    expect(multiSentence.cueOf('(')).toBe('aside');
    expect(multiSentence.cueOf('late')).toBe('aside');
    expect(multiSentence.cueOf('She')).toBe('aside');
    expect(multiSentence.cueOf('truth')).toBe('aside');
    expect(multiSentence.cueOf(')')).toBe('aside');
    expect(multiSentence.cueOf('beside')).toBeUndefined();

    const unmatched = layOut('Start (and never stop reading.');
    expect(unmatched.cueOf('(')).toBe('punctuation');
    expect(unmatched.cueOf('never')).toBe('negation');
  });
});
