import { digestMessage } from './discord.js';
import { reconcile, snapshot, type State } from './model.js';

/** A reproducible preview using the production change detector and renderer. */
function page(id: string, name: string, text: string) {
  return snapshot({ formatVersion: '2.0', id, properties: { name }, blocks: [{ text }] }, []);
}

const empty: State = {
  version: 2,
  scope: 'demo',
  initialized: false,
  entries: {},
  scanRetryAt: 0,
  deliveryRetryAt: 0,
};
const before = reconcile(
  empty,
  {
    atlas: page('atlas', 'Atlas field guide', 'Draft'),
    sketch: page('sketch', 'Sketchbook', 'Notes'),
  },
  0,
);
const after = reconcile(
  before,
  {
    atlas: page('atlas', 'Atlas field guide', 'Second edition'),
    tides: page('tides', 'Tide tables', 'March'),
    sketch: null,
  },
  1,
);

const card = digestMessage(after, 'demo', { city: 'UTC', at: 2 })!.embeds[0]!;
console.log([card.title, card.description, card.footer.text].join('\n'));
