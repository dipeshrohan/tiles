// The files the app adds beside the bundle, and the build of each: a digest of what is in it, put in as
// the bundle is built (scripts/pages.js) and named in the file's address, so one kept by a cache from
// before an update isn't taken for this one (#630, #640). Empty in the sources.

// The pages with a file of their own (js/lib/pages.ts).
export const PAGE_BUILDS = {
  styleguide: '',
  maintenance: '',
  jobs: '',
  onboarding: '',
  sample: '',
  // The sample site's recorded answers, written by scripts/sample-site.js, not by the build.
  'sample-plant': '',
  'sample-warnings': '',
};

// The others, by name: help-data, glossary-data and messages-<code>.
export const FILE_BUILDS: Readonly<Record<string, string>> = {};
