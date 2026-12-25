// The Plant page's cards that need the API's models and backtests, in a file of their own
// (js/page-cards.js) loaded when the page is opened: detector templates on a place (T7.02) and setpoint
// recommendations on a machine (T11.02). js/views/plant.ts draws their heads, and their shape until then.
export { bindTemplates, templatesBody } from './detector-templates-card.ts';
export { bindRecs, recsBody } from './recommendations-card.ts';
