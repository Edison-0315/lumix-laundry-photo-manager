/** Creates one application session. No DOM, API or persistent settings access. */
export function createState() {
  const state = {
    view: "sd",
    libraryScope: "activity",
    allPeople: [],
    source: null,
    sourceFolder: "",
    format: "all",
    scanId: null,
    sourcePhotos: [],
    importMarks: new Map(),
    hideImported: false,
    sortOrder: "default",
    photoSorts: {},
    photos: [],
    activities: [],
    people: [],
    identities: [],
    identityId: null,
    identitiesLoading: false,
    identitiesError: '',
    activity: null,
    person: "all",
    stage: "all",
    date: "all",
    onlySelected: false,
    ratingFilter: "all",
    stackId: null,
    stackMode: "flat",
    reviewStacks: [],
    qualityMap: new Map(),
    savedReviewFilters: [],
    selected: { sd: new Set(), library: new Set() },
    anchor: { sd: null, library: null },
    current: null,
    navigationRevision: 0,
    thumbSize: 240,
    settings: {},
    busy: false,
    psFormat: "raw",
    lastOperation: null,
    editTask: null,
  };
  state.browse = "folders";
  state.peopleCollapsed = false;
  state.readFormat = "both";
  return state;
}
