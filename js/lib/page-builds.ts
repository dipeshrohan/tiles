// The files the app adds beside the bundle, and the build of each: a digest of what is in it, put in as
// the bundle is built (scripts/pages.js) and named in the file's address, so one kept by a cache from
// before an update isn't taken for this one (#630, #640). Empty in the sources.

// The pages with a file of their own (js/lib/pages.ts).
export const PAGE_BUILDS = {
  styleguide: '',
  maintenance: '',
  'work-orders': '',
  jobs: '',
  cards: '',
  roi: '',
  quality: '',
  physics: '',
  onboarding: '',
  settings: '',
  sample: '',
  // The sample site's recorded answers, written by scripts/sample-site.js, not by the build.
  'sample-plant': '',
  'sample-warnings': '',
  'sample-events': '',
  'sample-floor': '',
  'sample-maintenance': '',
  'sample-week-dc01': '',
  'sample-week-dc02': '',
  'sample-week-dc03': '',
  'sample-week-dc04': '',
  'sample-week-other': '',
  'sample-hours-dc01': '',
  'sample-hours-dc02': '',
  'sample-hours-dc03': '',
  'sample-hours-dc04': '',
  'sample-hours-other': '',
  'sample-table-dc01': '',
  'sample-table-dc02': '',
  'sample-table-dc03': '',
  'sample-table-dc04': '',
};

// The others, by name: help-data, glossary-data and messages-<code>.
export const FILE_BUILDS: Readonly<Record<string, string>> = {};
