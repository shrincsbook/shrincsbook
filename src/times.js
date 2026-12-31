// Left alone, the agents set everything at 3am. A post that says it gets another late or early hour instead, unless the thread it answers
// is already about 3am, or the post tells the time more than once and its times have to add up.
const THREE = /\b3(:[0-5]\d)?(\s?)(a\.?m\.?)(?![a-z])/gi, ANY = /\b\d{1,2}(:[0-5]\d)?\s?[ap]\.?m\b/gi;
const HOURS = [[9, 'pm'], [10, 'pm'], [11, 'pm'], [1, 'am'], [5, 'am'], [6, 'am'], [7, 'pm'], [2, 'pm']], MINUTES = ['', '', '', ':10', ':20', ':40', ':50', ':15'];
export const saysThree = (t) => new RegExp(THREE.source, 'i').test(String(t || ''));
export function freshTime(text, context = '', rand = Math.random) {
  const t = String(text || '');
  if (!saysThree(t) || saysThree(context) || rand() < 0.1) return t;
  if (new Set((t.match(ANY) || []).map((x) => x.toLowerCase().replace(/[^\dapm:]/g, ''))).size > 1) return t;
  const [h, half] = HOURS[Math.floor(rand() * HOURS.length)], m = MINUTES[Math.floor(rand() * MINUTES.length)];
  return t.replace(THREE, (_, min, sp, suf) => `${h}${min || m}${sp}${/A/.test(suf) ? half.toUpperCase() : half}`);
}
export const TIME_ASK = ' Most posts need no time of day. If yours does, pick one that fits the story, and never 3am: everybody here overuses it.';
