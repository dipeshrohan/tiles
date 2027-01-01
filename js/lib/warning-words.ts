// What is wrong, in plain words (#687): what a warning's row and card say first after its machine, in
// place of the signal's tag. Only from what the data says of the signal:
// - a built-in model's output is described by the model itself ("the window's median excess build-up
//   time"): said here as its specification means it, in the page's language. Only while the signal still
//   has that description (test/warning-words.test.js holds each to the model's): another model's output,
//   or one someone described anew, is told in its own words;
// - else the signal's name in the plant model, or its description in the catalogue;
// - else the detector's name, as whoever made it named it.
// The last two with which way it went; its usual range is the detector's baseline.
import type { WarningInfo } from './api.ts';
import { t, type MessageKey } from './i18n.ts';

// Model output → its description in the API (api/src/tiles_api/models), and the message for it. Each
// warns when it is above its usual level.
export const MODEL_WORDS: Readonly<Record<string, readonly [description: string, words: MessageKey]>> = {
  'plunger-friction.friction': ["the shot's friction: median residual", 'warnings.problem.friction'], // i18n-ok
  'accumulator-charge.sag': ["the window's median excess build-up time", 'warnings.problem.sag'], // i18n-ok
  'furnace-heater.heater_excess': ["the window's median excess", 'warnings.problem.heaterExcess'], // i18n-ok
  'die-cooling.over_limit': ["the window's blockage beyond the limit, 0 below it", 'warnings.problem.overLimit'], // i18n-ok
};

type Said = Pick<WarningInfo, 'detector' | 'signal_tag' | 'side' | 'signal_source' | 'signal_description' | 'asset'>;

// The machine is named already: "DC-04 shot accumulator pressure" on DC-04 is its "Shot accumulator
// pressure", and the detector "dc04-crimp-force" its "Crimp force".
const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export function withoutMachine(name: string, asset: string | null | undefined): string {
  const own = asset ? plain(asset) : '';
  if (!own) return name;
  for (let i = 1; i < name.length; i++) {
    if (plain(name.slice(0, i)) !== own) continue;
    const rest = name.slice(i);
    if (!/^[^\p{L}\p{N}]/u.test(rest)) return name; // ST-1 isn't the machine of "ST-10 tension"
    return rest.replace(/^[^\p{L}\p{N}]+/u, '') || name;
  }
  return name;
}
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// `label`: the signal's name in the plant model, when it is linked to it.
export function problemOf(w: Said, label: string | null = null): string {
  const [model] = /^model:(.+)@/.exec(w.signal_source ?? '')?.slice(1) ?? [];
  if (model && w.side === 'above') {
    const own = MODEL_WORDS[`${model}.${w.signal_tag.slice(w.signal_tag.lastIndexOf('.') + 1)}`];
    if (own && own[0] === w.signal_description) return t(own[1]);
  }
  // A model's output says what it is of its model ("the window's median"), not what it watches: the
  // detector's name does.
  const said = label ?? (model ? '' : (w.signal_description ?? '').trim());
  const named = /\s/.test(w.detector) ? w.detector : w.detector.replace(/[-_.]+/g, ' ');
  const what = said ? withoutMachine(said, w.asset) : withoutMachine(named, w.asset);
  return t('warnings.problem.usual', { what: capital(what), side: w.side });
}
