export type RoleEntry = { readonly text: string; readonly tagged: string };

export const roleGold: readonly RoleEntry[] = [
  {
    text: 'The old man walked slowly to the river.',
    tagged:
      'The:determiner old:adjective man:noun walked:verb slowly:adverb to:preposition the:determiner river:noun .:punctuation'
  },
  {
    text: "She didn't see anything, but he never stopped looking.",
    tagged:
      "She:pronoun did:verb n't:negation see:verb anything:pronoun ,:punctuation but:conjunction he:pronoun never:negation stopped:verb looking:verb .:punctuation"
  },
  {
    text: 'Twenty children played in the park on 5 May 1990.',
    tagged:
      'Twenty:number children:noun played:verb in:preposition the:determiner park:noun on:preposition 5:number May:noun 1990:number .:punctuation'
  },
  {
    text: 'Her quick answer surprised the careful teacher.',
    tagged:
      'Her:determiner quick:adjective answer:noun surprised:verb the:determiner careful:adjective teacher:noun .:punctuation'
  },
  {
    text: 'We could hardly hear the music because the room was very loud.',
    tagged:
      'We:pronoun could:verb hardly:adverb hear:verb the:determiner music:noun because:conjunction the:determiner room:noun was:verb very:adverb loud:adjective .:punctuation'
  },
  {
    text: 'Nobody knew whether the bridge would hold.',
    tagged:
      'Nobody:pronoun knew:verb whether:conjunction the:determiner bridge:noun would:verb hold:verb .:punctuation'
  },
  {
    text: 'Holmes lit his pipe and smoked in silence for an hour.',
    tagged:
      'Holmes:noun lit:verb his:determiner pipe:noun and:conjunction smoked:verb in:preposition silence:noun for:preposition an:determiner hour:noun .:punctuation'
  },
  {
    text: 'The light rain fell on the empty streets of London.',
    tagged:
      'The:determiner light:adjective rain:noun fell:verb on:preposition the:determiner empty:adjective streets:noun of:preposition London:noun .:punctuation'
  },
  {
    text: 'They run every morning, but their run today was short.',
    tagged:
      'They:pronoun run:verb every:determiner morning:noun ,:punctuation but:conjunction their:determiner run:noun today:adverb was:verb short:adjective .:punctuation'
  },
  {
    text: 'None of the answers were correct, and neither was the question.',
    tagged:
      'None:negation of:preposition the:determiner answers:noun were:verb correct:adjective ,:punctuation and:conjunction neither:negation was:verb the:determiner question:noun .:punctuation'
  },
  {
    text: 'I saw a beautiful bird that sang loudly near my window.',
    tagged:
      'I:pronoun saw:verb a:determiner beautiful:adjective bird:noun that:pronoun sang:verb loudly:adverb near:preposition my:determiner window:noun .:punctuation'
  },
  {
    text: 'Several large ships arrived early yesterday.',
    tagged:
      'Several:determiner large:adjective ships:noun arrived:verb early:adverb yesterday:adverb .:punctuation'
  },
  {
    text: 'The report that she wrote contains three serious errors.',
    tagged:
      'The:determiner report:noun that:pronoun she:pronoun wrote:verb contains:verb three:number serious:adjective errors:noun .:punctuation'
  },
  {
    text: 'He said that the plan was dangerous and expensive.',
    tagged:
      'He:pronoun said:verb that:conjunction the:determiner plan:noun was:verb dangerous:adjective and:conjunction expensive:adjective .:punctuation'
  },
  {
    text: 'My marriage had drifted us away from each other.',
    tagged:
      'My:determiner marriage:noun had:verb drifted:verb us:pronoun away:adverb from:preposition each:determiner other:pronoun .:punctuation'
  },
  {
    text: 'The house stood quietly beside a narrow lane.',
    tagged:
      'The:determiner house:noun stood:verb quietly:adverb beside:preposition a:determiner narrow:adjective lane:noun .:punctuation'
  },
  {
    text: 'I want that blue coat, not this one.',
    tagged:
      'I:pronoun want:verb that:determiner blue:adjective coat:noun ,:punctuation not:negation this:determiner one:pronoun .:punctuation'
  },
  {
    text: 'Nothing could stop the storm that destroyed nine houses.',
    tagged:
      'Nothing:negation could:verb stop:verb the:determiner storm:noun that:pronoun destroyed:verb nine:number houses:noun .:punctuation'
  },
  {
    text: 'He was still, as ever, deeply attracted by the study of crime.',
    tagged:
      'He:pronoun was:verb still:adverb ,:punctuation as:preposition ever:adverb ,:punctuation deeply:adverb attracted:verb by:preposition the:determiner study:noun of:preposition crime:noun .:punctuation'
  },
  {
    text: 'His manner was not effusive.',
    tagged:
      'His:determiner manner:noun was:verb not:negation effusive:adjective .:punctuation'
  },
  {
    text: 'I could not help laughing at the ease with which he explained his process of deduction.',
    tagged:
      'I:pronoun could:verb not:negation help:verb laughing:verb at:preposition the:determiner ease:noun with:preposition which:pronoun he:pronoun explained:verb his:determiner process:noun of:preposition deduction:noun .:punctuation'
  },
  {
    text: 'The room was brilliantly lit, and a lamp stood upon the table.',
    tagged:
      'The:determiner room:noun was:verb brilliantly:adverb lit:verb ,:punctuation and:conjunction a:determiner lamp:noun stood:verb upon:preposition the:determiner table:noun .:punctuation'
  },
  {
    text: 'She sent me a short note with a photograph of herself.',
    tagged:
      'She:pronoun sent:verb me:pronoun a:determiner short:adjective note:noun with:preposition a:determiner photograph:noun of:preposition herself:pronoun .:punctuation'
  },
  {
    text: 'Two hours passed slowly while we waited for the king.',
    tagged:
      'Two:number hours:noun passed:verb slowly:adverb while:conjunction we:pronoun waited:verb for:preposition the:determiner king:noun .:punctuation'
  },
  {
    text: 'The streets were wet and the wind blew cold from the river.',
    tagged:
      'The:determiner streets:noun were:verb wet:adjective and:conjunction the:determiner wind:noun blew:verb cold:adjective from:preposition the:determiner river:noun .:punctuation'
  }
];

export const parseTagged = (
  tagged: string
): readonly { readonly text: string; readonly role: string }[] =>
  tagged.split(' ').map((pair) => {
    const at = pair.lastIndexOf(':');
    return { text: pair.slice(0, at), role: pair.slice(at + 1) };
  });
