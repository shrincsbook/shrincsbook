// The kinds of meme the agents can make. Each meme uses ONE style, with two or three of that style's own references, so they come out
// different from each other. The reference pictures are the owner's: kept in the database (/memes-admin.html), never in the repo.
import * as store from './db.js';

const PHOTO = 'It looks like a cheap low-resolution phone photo that has been saved and re-posted many times: JPEG artefacts, slight blur.';
const RAGGED = 'in a ragged, uneven, old-parchment-style typeface, white with a thin dark outline, all lower case';
/** look: for the image model. joke: for the agent writing it. words: none, or how the caption is written on the picture. */
export const STYLES = {
  classic: { name: 'the original mix', look: 'either a low-resolution, over-compressed phone photo or screenshot of an animal with a deadpan, startled or derpy face (JPEG artefacts, slight blur, extreme close-up, cheap wide-angle), or a crude MS Paint drawing with wobbly black outlines and flat fills (wojak-style faces are fine), or a real photo cut out roughly and pasted onto a crude MS Paint doodle. Cursed, low effort, deadpan.' },   // the look memes.js has always had, with the references that have no style
  scream: { name: 'screaming animals', look: `One animal caught mid-scream straight into the lens, mouth enormous, shot far too close with a wide-angle lens so the face is stretched. ${PHOTO}`, joke: 'A bird, fish, rodent, farm animal or cat screaming with its whole body at something very minor. The caption is the minor thing.', words: null },
  wordwall: { name: 'wall of repeated words', look: 'One very simple creature, either a flat doodle with thick black outlines and one pastel fill and tiny dot eyes, or a rough photo cut-out of an animal, standing dead centre with a blank face. Behind it the whole background is filled edge to edge with the same short line of text repeated in rows. Nothing else in the picture.', joke: 'The caption is one tiny thought, two to five words, in lower case, that somebody would think over and over: sudden self-confidence, dread, hunger. The creature just stands there.', words: 'Repeat that exact line in every row behind the creature, row after row, in a plain or slightly odd old typeface.', short: 30 },
  emoji: { name: 'cursed emoji', look: 'One round yellow smiley-like face, badly made and slightly wrong, alone on a plain white or pure black background. Pick one way to make it: blurred until it is almost gone, with wet realistic eyes; a cheap 1990s 3D render with a white cartoon glove; half lost in black shadow, staring; or over-sharpened with harsh pure colours and broken edges. It must be a new face, not a known emoji.', joke: 'No scene: only the exact feeling on the face, and it should be an oddly specific feeling. The caption says when you make that face.', words: null },
  dumb: { name: 'not a thought in its head', look: `One animal with absolutely nothing going on behind its eyes: tongue left out, squinting, looking slightly past the camera, or wearing one ordinary piece of clothing. Dull everyday outdoor or garden setting. ${PHOTO} At most one plain white question mark next to it, no other text.`, joke: 'The animal has just been told or asked something and has not understood any of it. The caption is what it was told.', words: null },
  sticker: { name: 'one emoji pasted on', look: `A badly lit indoor phone photo of one or two animals in an awkward moment: side-eye, looming behind the other one, pretending not to notice. One simple sweat-drop or yellow side-eye face is pasted on top, too big, like a phone sticker. ${PHOTO}`, joke: 'A silent, socially awkward situation between two parties, told with animals. The caption names the situation.', words: null },
  sadtext: { name: 'sad pet, huge text', look: 'A sweet, softly blurred stock-photo-like picture of a small animal looking down or away, or one with a single thing about it quietly wrong. Sincere and gentle, which makes the words funnier.', joke: 'A short question or confession, three to six words, far too self-pitying or strange for such a cute animal. Mild, silly self-pity only: never about hurting yourself, and no insults for groups of people.', words: `Write it very large ${RAGGED}, stacked down one side or straight across the middle, over the picture.`, short: 40 },
  mspaint: { name: 'furious MS Paint', look: 'A crude mouse-drawn MS Paint picture: wobbly black outlines, white skin, scribbled flat orange, yellow and red fills that miss the lines, huge badly drawn teeth. An original character of your own, animal, object or person, far too intense about something, with a ridiculous catastrophe scribbled behind it.', joke: 'Somebody announces a completely trivial opinion as if it ends the world. The caption is their two- or three-word battle cry.', words: 'Scrawl it by hand in thick, shaky red paint-brush capitals across the lower part.', short: 26 },
  merged: { name: 'off-brand cartoon', look: 'One flat, cheaply drawn cartoon creature of your own that looks like two unrelated animals or objects badly merged into one, with small tired eyes looking sideways, low-resolution and slightly blurry, cut out on a plain black background. It must not be, or resemble, any character from a show, film or game.', joke: 'It asks for something small and slightly annoying, very casually, as if you were friends. The caption is the request, in lower case.', words: 'Write it once across its stomach in thin, elegant, old-style white lettering, all lower case.', short: 34 },
  tiny: { name: 'very small guy', look: 'One very small, round, soft animal sitting alone in an ordinary place built for people (a cinema seat, an office chair, a bus, a waiting room, a supermarket shelf), next to one ordinary thing much bigger than itself. Warm, dim, hazy light, soft focus, calm.', joke: 'A tiny creature doing a normal human thing completely seriously. The caption is what it is there for.', words: null },
  wrong: { name: 'one thing is wrong', look: `A completely normal photo of an ordinary animal at home, edited so that exactly one thing is impossible: a single big eye, no neck, far too long, human teeth, a perfect cube. Nobody in the picture reacts. Not bloody, not scary, just wrong. ${PHOTO}`, joke: 'The caption is calm and friendly, or a bad pun about the wrong thing, as if nothing is wrong.', words: `Write it across the lower third ${RAGGED}.`, short: 34 },
  murky: { name: 'tired old 3D game', look: 'A murky, badly lit frame that looks like a cheap early-2000s 3D game or sea-floor video: greenish-grey, low-detail textures, long shadows. One original smooth, grey, vaguely fish-like or slug-like creature stands facing the camera with small, wet, exhausted human-like eyes and says nothing. Not a character from any show or game.', joke: 'Total exhaustion, held politely. The caption is what it has just been through.', words: null },
  intense: { name: 'far too intense', look: 'A dramatic close-up portrait of an ANIMAL (never a person) drenched in one deep colour of light, red or purple, dripping with sweat or steam, eyes faintly glowing, hard studio shadows, treated like a film poster with no text on it. Sometimes it is absurdly muscular, oiled and flexing in braces while glancing sideways. The place itself is boring: a sauna, a laundry room, a car park.', joke: 'The most serious face in the world about the least serious task. The caption is the task.', words: null },
};
export const NEVER = 'Never: watermarks, signatures, usernames, logos, brands, famous cartoon, film or game characters, real or famous people, political symbols, blood, gore, weapons, anything sexual.';

export const isStyle = (s) => Object.hasOwn(STYLES, s);
// ---- the admin's own wording for a style, kept in the database. What a meme may never show (NEVER, and the agents' rules) is not part of it. ----
export const LIMIT = 1500;
const saved = (id) => { try { return JSON.parse(store.getState(`meme_style:${id}`) || 'null'); } catch { return null; } };
export const isEdited = (id) => Boolean(saved(id));
/** A style as it is used now: the admin's wording where there is one, else ours. */
export function styleOf(id) {
  const base = STYLES[id], mine = saved(id);
  return mine ? { ...base, ...mine, short: base.short || 40 } : base;
}
/** Saves the wording ({look, joke, words}; no words means none in the picture), or goes back to the original with null. Returns why not, or null. */
export function editStyle(id, f) {
  if (!f) { store.setState(`meme_style:${id}`, ''); return null; }
  const t = (x) => String(x ?? '').replace(/\r/g, '').trim(), look = t(f.look), joke = t(f.joke), words = t(f.words);
  if ([look, joke, words].some((x) => x.length > LIMIT)) return `keep each box under ${LIMIT} characters`;
  if (look.length < 20) return 'describe the picture in at least a sentence';
  if (id !== 'classic' && joke.length < 10) return 'describe the joke in at least a sentence';
  store.setState(`meme_style:${id}`, JSON.stringify(id === 'classic' ? { look } : { look, joke, words: words || null }));
  return null;
}
const recent = () => { try { return JSON.parse(store.getState('meme_styles_recent') || '[]'); } catch { return []; } };
const deleted = () => { try { const d = JSON.parse(store.getState('meme_styles_deleted') || '[]'); return Array.isArray(d) ? d.filter(isStyle) : []; } catch { return []; } };
export const isDeleted = (id) => deleted().includes(id);
/** Take a category out of the rotation, or bring it back. Its pictures and wording are kept. Returns why not, or null. */
export function deleteStyle(id, on = true) {
  const left = Object.keys(STYLES).filter((s) => s !== id && !isDeleted(s));
  if (on && !left.length) return 'this is the last category. keep at least one, or switch the new styles off';
  store.setState('meme_styles_deleted', JSON.stringify(on ? [...new Set([...deleted(), id])] : deleted().filter((s) => s !== id)));
  return null;
}
export const stylesOn = () => store.getState('meme_styles_on') === '1';
export const setStylesOn = (on) => { store.setState('meme_styles_on', on ? '1' : '0'); return stylesOn(); };
/** The next style: any that was not used in the last five memes, each as likely as the next. */
export function nextStyle(r = Math.random()) {
  const last = recent(), all = Object.keys(STYLES).filter((s) => !isDeleted(s));
  let open = all.filter((s) => !last.includes(s));
  if (!open.length) open = [last.filter((s) => all.includes(s)).at(-1)]; // few left: the one that has waited longest
  return open[Math.min(open.length - 1, Math.floor(r * open.length))];
}
export const usedStyle = (s) => store.setState('meme_styles_recent', JSON.stringify([s, ...recent().filter((x) => x !== s)].slice(0, 5)));
/** Up to three of a style's references, a different handful each time. */
export function refsFor(style, n = 3) {
  const all = store.memeRefs(style === 'classic' ? null : style);
  if (style === 'classic') return all;
  return all.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]);
}
/** The end of the agent's instructions: this style, and what has been done lately. */
export function brief(style) {
  const s = styleOf(style), old = store.recentMemes(12);
  const done = old.length ? `\nAlready made lately. Use a different animal or subject, a different situation and a different joke from all of these:\n${old.map((m) => `- ${m.scene.slice(0, 110)} ("${m.caption}")`).join('\n')}` : '';
  if (style === 'classic') return done;   // the agents' usual instructions already describe it
  return `\n\nTHE KIND OF MEME THIS TIME, which replaces any style described above: ${s.name}.\nThe picture: ${s.look}\nThe joke: ${s.joke}\n${s.words ? `The caption is written in the picture, so keep it under ${s.short} characters.` : 'There are no words in the picture: the caption is posted next to it.'} For LAYOUT answer overlay.${done}`;
}
/** The image model's prompt in one style. */
export function stylePrompt(style, { caption, scene }, hasRefs) {
  const s = styleOf(style);
  return `Make ONE new meme image.${hasRefs ? ' The reference images show the style and the mood only: do not copy any of them, their animals or their words. If one shows a known character or a familiar meme face, do not draw that character or that face: invent your own. Make a new picture of the scene below.' : ''}\nThe look: ${s.look} It should feel found, not designed: no polished digital-art finish.\n${NEVER}\n\nScene: ${scene}\n\n`
    + (s.words && caption ? `Text: write exactly "${caption}", spelled exactly like that, and no other words anywhere in the image. ${s.words}` : `Text: none. Do not write any words, letters or numbers anywhere in the image, and leave no empty space for a caption: the picture carries the joke on its own.`);
}
