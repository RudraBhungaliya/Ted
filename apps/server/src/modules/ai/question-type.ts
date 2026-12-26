export type QuestionType =
  | "behavioral"
  | "coding"
  | "system_design"
  | "general";

export type QuestionKind = {
  type: QuestionType;
  /** Builds on the previous question, whose type it takes over if unclear. */
  isFollowUp: boolean;
};

type Rule = {
  type: Exclude<QuestionType, "general">;
  weight: number;
  pattern: RegExp;
  /** Clearly starts a new topic, so it is never a follow-up. */
  opensTopic?: boolean;
};

const STRUCTURES =
  "arrays?|strings?|(?:linked |sub)?lists?|(?:binary |search )?trees?|graphs?|matrix|stacks?|queues?|heaps?|hash ?(?:maps?|tables?)|palindromes?|anagrams?|integers?|substrings?|subarrays?";
const PROGRAMS =
  "functions?|methods?|programs?|algorithms?|quer(?:y|ies)|class(?:es)?|scripts?|code|loops?";

const HARD_THINGS =
  "conflict|disagreement|failure|mistake|challenge|setback|achievement|accomplishment|project|decision|deadline|problem|bug|issue|incident|situation|experience|feature";
const SOFT_SKILLS =
  "leadership|teamwork|collaboration|ownership|initiative|mentoring|conflict resolution|working under pressure";

// Listed by priority: on a tie the first type wins. "Tell me about a time you
// scaled a service" asks for a story, not for an architecture.
const RULES: Rule[] = [
  {
    type: "behavioral",
    weight: 6,
    opensTopic: true,
    pattern:
      /\b(?:tell|walk|talk|give|share|describe|think|recall|example)\b.{0,40}\b(?:a time|a situation|an occasion|an instance|a moment|when you(?:'ve| have| had)?)\b/,
  },
  {
    type: "behavioral",
    weight: 4,
    opensTopic: true,
    pattern: new RegExp(
      `\\b(?:have you (?:ever|had to)|describe how you \\w+ed|when was the last time you|(?:describe|discuss|share|(?:tell me|talk) about|walk me through|what(?:'s| is| was)) (?:a|an|the|your|one) (?:[\\w-]+ ){0,3}(?:${HARD_THINGS})\\b(?!.*\\b(?:with this|in this|here)\\b)|(?:example|examples) of (?:\\w+ ){0,2}(?:${SOFT_SKILLS}))\\b`,
    ),
  },
  {
    type: "behavioral",
    weight: 3,
    pattern:
      /\b(?:how (?:do|did|would) you (?:handle|deal with|resolve|manage|prioriti[sz]e|react to) (?:\w+ ){0,4}(?:situations?|conflicts?|disagreements?|feedback|criticism|pressure|stress|deadlines?|priorities|cowork\w+|colleagues?|teammates?|stakeholders?|managers?)|(?:hardest|toughest|biggest|worst|best|proudest|most \w+) (?:\w+ ){0,3}you(?:'ve| have| had)?|proudest|most proud|disagreed? with (?:your|a) )/,
  },
  {
    type: "system_design",
    weight: 5,
    opensTopic: true,
    pattern: new RegExp(
      `\\b(?:design|architect|(?:how (?:would|do|can) you|let's|let us) build)(?: (?:me|us))? (?:a|an|the|something like|your own)\\b(?! (?:relationship|team|culture|strong|good|great))(?! (?:\\w+ ){0,3}(?:${PROGRAMS})\\b)`,
    ),
  },
  {
    // "Design YouTube", but not "What does the word design mean?"
    type: "system_design",
    weight: 5,
    opensTopic: true,
    pattern: new RegExp(
      `(?:^|[,.] |\\b(?:let's|let us|to|you|please) )design (?!(?:patterns?|an?|the|thinking|this|that|it)\\b)(?!(?:\\w+ ){0,3}(?:${PROGRAMS})\\b)\\w`,
    ),
  },
  {
    type: "system_design",
    weight: 3,
    pattern:
      /\b(?:servers?|services?|data ?cent(?:er|re)s?|databases?|regions?|nodes?|systems?|sites?)\b.{0,30}\b(?:fails?|crash(?:es)?|go(?:es)? down|outage|stays? up|scales?|available|reliable|overloaded)\b/,
  },
  {
    type: "system_design",
    weight: 4,
    pattern:
      /\b(?:system design|high[- ]level design|how (?:would|do|did) you (?:design|architect|scale)|(?:scale|handle|support|serve)\b.{0,30}\b(?:millions?|billions?|thousands?)|(?:millions?|billions?) (?:of )?(?:\w+ )?(?:users|requests|events|messages|connections))\b/,
  },
  {
    type: "system_design",
    weight: 2,
    pattern:
      /\b(?:shard(?:s|ed|ing)?|load balanc\w+|replication|high availability|fault[- ]toleran\w+|microservices?|event[- ]driven|message queues?|cap theorem|eventual consistency|rate limit\w*|cdn|throughput|(?:heavy|high|peak) (?:traffic|load)|(?:what|which) database (?:would|should)|bottlenecks?|single point of failure|architecture)\b/,
  },
  {
    type: "coding",
    weight: 5,
    opensTopic: true,
    pattern: new RegExp(
      `\\b(?:(?:write|implement|code(?: up)?|design|create) (?:me |us )?(?:a|an|the|some) (?:[\\w-]+ ){0,4}(?:${PROGRAMS}|${STRUCTURES}|cache|iterator|parser)|(?:given|(?:you|we) have|there(?:'s| is)) (?:a|an|two|the) (?:\\w+ ){0,4}(?:${STRUCTURES}))\\b`,
    ),
  },
  {
    type: "coding",
    weight: 4,
    pattern: new RegExp(
      `\\b(?:(?:time|space|runtime) complexity|big[- ]?o\\b|leetcode|fizz ?buzz|(?:two|three|2|3)[- ]sum|(?:solve|optimi[sz]e|improve|refactor|debug) (?:this|that|the|your) (?:\\w+ )?(?:solution|code|function|algorithm|problem|quer(?:y|ies))|(?:reverse|sort|merge|traverse|rotate|invert|search|find|detect|remove|count|check|determine|compute|return|print|convert|flatten|balance|compare|validate|swap|insert)\\b.{0,40}\\b(?:${STRUCTURES}))\\b`,
    ),
  },
  {
    type: "coding",
    weight: 2,
    pattern:
      /\b(?:algorithm|recursi(?:on|ve|vely)|dynamic programming|memoi[sz]ation|binary search|two pointers?|sliding window|breadth[- ]first|depth[- ]first|bfs|dfs|edge cases?|brute force|pseudo ?code|in[- ]place)\b/,
  },
];

const MIN_SCORE = 2;
const MAX_FOLLOW_UP_WORDS = 16;

const FILLERS =
  /^(?:(?:ok(?:ay)?|so|great|right|yeah|yes|alright|all right|got it|cool|nice|thanks|thank you|interesting|i see|makes sense|good|perfect|sure|um+|uh+|hmm+|well)\b[\s,.!-]*)+/;

const FOLLOW_UP =
  /^(?:and|but|or)\b|^(?:why|how so|how|such as|like what|what else|anything else|for example|really)\W*$|\b(?:elaborate|go(?:ing)? (?:a (?:bit|little) )?deeper|(?:tell me|say|talk) (?:a (?:bit|little) )?more|expand on|dig into|what about|how about|what if|what happened (?:next|then|after)|what (?:was|were) the (?:result|outcome|impact)s?|do differently|do (?:it|that) again|instead)\b/;

// Words that only make sense with what was said before, unless they refer to
// something in the same sentence: "a project that failed", "an array ... in it".
const REFERENCE =
  /^(?!.*\b(?:an?|anything|something|someone)\b.*\b(?:that|it|them)\b).*\b(?:that|it|those|them|these|this(?! (?:role|job|company|position|team|opportunity|industry)))\b/;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
}

function matchRules(text: string) {
  const scores = { behavioral: 0, system_design: 0, coding: 0 };
  let opensTopic = false;

  for (const rule of RULES) {
    if (!rule.pattern.test(text)) continue;
    scores[rule.type] += rule.weight;
    opensTopic ||= Boolean(rule.opensTopic);
  }

  let type: QuestionType = "general";
  let best = MIN_SCORE - 1;
  for (const candidate of ["behavioral", "system_design", "coding"] as const) {
    if (scores[candidate] > best) {
      type = candidate;
      best = scores[candidate];
    }
  }
  return { type, opensTopic };
}

/**
 * Classifies an interviewer question with plain rules, because a model call
 * would delay the answer. `previousQuestions` are in the order asked.
 */
export function classifyQuestion(
  question: string,
  previousQuestions: string[] = [],
): QuestionKind {
  const text = normalize(question);
  const { type, opensTopic } = matchRules(text);

  const core = text.replace(FILLERS, "");
  const isFollowUp =
    previousQuestions.length > 0 &&
    !opensTopic &&
    core.split(" ").length <= MAX_FOLLOW_UP_WORDS &&
    (FOLLOW_UP.test(core) || REFERENCE.test(core));

  if (!isFollowUp || type !== "general") return { type, isFollowUp };

  // "Why is that?" keeps the topic, however many follow-ups came before it.
  const earlier = previousQuestions.slice(0, -1);
  return {
    type: classifyQuestion(previousQuestions.at(-1)!, earlier).type,
    isFollowUp,
  };
}
