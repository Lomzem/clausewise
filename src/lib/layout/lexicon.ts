const words = (list: string): ReadonlySet<string> =>
  new Set(list.trim().split(/\s+/u));

export const abbreviations = words(`
  mr mrs ms dr prof st jr sr rev hon gen col capt lt sgt mt vs etc inc ltd co
  no nos fig figs vol vols pp cf approx dept est jan feb mar apr jun jul aug
  sep sept oct nov dec
`);

export const nonTerminalAbbreviations = words(`
  mr. mrs. ms. dr. prof. st. jr. sr. rev. hon. gen. col. capt. lt. sgt. mt.
  vs. cf. no. nos. fig. figs. vol. vols. pp. approx. e.g. i.e.
`);

export const negations = words(
  `not never no n't n’t nothing none neither nor cannot`
);

export const auxiliaries = words(`
  am is are was were be been being have has had having do does did will would
  shall should can could may might must ought 's ’s 're ’re 've ’ve 'd ’d 'll ’ll
`);

export const nominativePronouns = words(`i you he she we they it`);

export const possessiveDeterminers = words(`my your his her its our their`);

export const determiners = words(`
  a an the this these those each every either some any all both few many much
  several such another other my your his her its our their whose what which
  no
`);

export const pronouns = words(`
  i me you he him she her it we us they them myself yourself himself herself
  itself ourselves yourselves themselves mine yours hers ours theirs who whom
  whose which what whoever whatever someone somebody something anyone anybody
  anything everyone everybody everything nobody one ones
`);

export const prepositions = words(`
  about above across against along amid among around as at behind below
  beneath beside besides between beyond by despite down during except for from
  in inside into like near of off on onto out outside over past per through
  throughout to toward towards under underneath unlike upon via with within
  without notwithstanding concerning regarding save
`);

export const conjunctions = words(`and but or nor yet so`);

export const relativeAntecedentPronouns = words(`
  those something anything everything nothing someone anyone everyone somebody
  anybody everybody all one
`);

export const contentNouns = words(`
  fact idea belief news hope claim notion evidence possibility chance feeling
  thought sense assumption view conclusion impression rumor rumour suggestion
  proof sign knowledge doubt fear theory argument statement report truth
  certainty assurance promise realization principle proposition conviction
  observation hypothesis premise warning reminder indication guarantee
  insistence contention expectation presumption
`);

export const openingQuotes = words(`" “ ‘ ' ( [`);

export const closingPunctuation = words(`. , ; : ! ? ) ] " ” ’ ' … ...`);

export const sentenceEnders = words(`. ! ? … ...`);

export const dashes = words(`— ― --`);

export const indefinitePronouns = words(`
  someone somebody something anyone anybody anything everyone everybody
  everything nobody whoever whatever
`);

export const timeAdverbs = words(`today yesterday tomorrow tonight`);

export const articles = words(`a an the`);

export const appositiveDeterminers = words(
  `a an the my your his her its our their`
);
