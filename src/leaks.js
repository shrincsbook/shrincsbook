// Now and then a model writes its instructions or its working-out into the post ("miner's reply, under 40 words, no name prefix: ...").
// tidy() finds that by its wording, per paragraph; the agent is asked to write the post again, and if it does it twice, those lines are cut.
const TELLS = [
  /\b(under|within|below|about|max(imum)?)\s+\d{2,3}\s+words\b/i, /\bwords or fewer\b/i, /\bword count\b/i, /\b\w+\(1\),?\s+\w+\(2\)/i,
  /\bno (name )?prefix\b/i, /\bno markdown\b/i, /\bno (financial|buy(\/sell)?) (advice|talk|calls?)\b.*\b(lowercase|crude|facts)\b/i,
  /\b(reply|response|post|answer) (should|must|needs?) (to |be |a |mock|correct|pedantic)/i, /\b(must|do) not invent\b.*\bfacts?\b/i,
  /\b(stick(ing)?|stay(ing)?|keep(ing)?) (to|on|within|to only) (the )?(\w+ )?facts\b.*(\bwords\b|\blowercase\b|\()/i, /\bthe (instructions?|prompt|system prompt) (say|says|said|asks?|wants?) (no|not|for|under|to|me|that|i)\b/i,
  /^\W*(hmm|wait|ok(ay)?|actually)?,?\s*(let me|i need to|i should|i have to) (check that|trim|rewrite|re-?write|recount|count (the )?words|be careful|redo|shorten|fix (that|this))\b/i,
  /\brewriting( it| that| this)? cleanly\b/i, /^\W*(final|revised|rewritten)( (version|answer|reply|post))?\s*:\s*$/i,
];
const esc = (s) => String(s || '').replace(/[^a-z0-9_]/gi, '');
/** Does this paragraph talk about the writing of the post instead of being the post? */
export function isLeak(par, agent = '') {
  const t = String(par || '').trim(), a = esc(agent);
  if (!t) return false;
  if (TELLS.some((re) => re.test(t))) return true;
  // "tree replying to miner:" as a stage direction on a line of its own
  return Boolean(a) && new RegExp(`^\\W*(reply (from|as) )?${a}('s)?( here)?,? (reply|replies|replying|answers|responds)\\b[^\\n]{0,60}[.:]\\s*$`, 'i').test(t);
}
const RESTART = /\brewriting|rewrite|revised|final version|let me (trim|redo|shorten|re-?write)/i;
/** { text, leaked }: the post without paragraphs about how it was written. After a "let me rewrite that", only the new version counts. */
export function tidy(raw, agent = '') {
  const pars = String(raw || '').split(/\n\s*\n/);
  let out = [], leaked = false;
  pars.forEach((p, i) => {
    if (!isLeak(p, agent)) return out.push(p);
    leaked = true;
    if (RESTART.test(p) && pars.slice(i + 1).some((x) => x.trim() && !isLeak(x, agent))) out = [];
  });
  return leaked ? { text: out.join('\n\n').trim(), leaked } : { text: String(raw || ''), leaked };
}
