/** Derived views over a supplied session; never loads files or renders UI. */
export function createQueries(state) {
  function selected() {
    return state.selected[state.view];
  }
  function basePhotos() {
    return state.view === "sd"
      ? state.sourcePhotos
      : state.photos.filter((p) =>
          (!state.identityId || p.identity_ids?.includes(state.identityId)) &&
          (state.identityId || state.libraryScope === 'all' || state.libraryScope === 'identities'
            ? !state.activity || p.activity_id === state.activity
            : p.activity_id === state.activity));
  }
  function sourceDirs(p) {
    return p.relative_dirs || [p.relative_dir || ""];
  }
  function scopedPhotos(ignoreSelection = false) {
    const rows = basePhotos().filter(
      (p) =>
        (state.view !== "sd" ||
          state.sourceFolder === "*" ||
          sourceDirs(p).includes(state.sourceFolder)) &&
        (state.format === "all" ||
          assets(p).some((a) => a.kind === state.format)) &&
        (state.view === "sd" ||
          state.person === "all" ||
          p.person_id === state.person) &&
        (state.view === "sd" ||
          state.stage === "all" ||
          (state.stage === "pending" && !p.edited) ||
          (state.stage === "edited" && p.edited) ||
          (state.stage === "exports" && p.primary_export_id)) &&
        (state.date === "all" ||
          (p.captured_at?.slice(0, 10) || "unknown") === state.date) &&
        ratingMatches(p) &&
        (ignoreSelection || !state.onlySelected || selected().has(p.id)),
    );
    // Sort a derived array: never reorder the catalog or the source scan.
    if (state.view === 'library' && state.libraryScope === 'all')
      rows.sort((a,b) => (b.captured_at || '').localeCompare(a.captured_at || '') || a.id.localeCompare(b.id));
    return rows;
  }
  function ratingMatches(p) {
    const filter = state.ratingFilter || 'all', rating = p.rating || 0;
    if (filter === 'all') return true;
    if (filter === 'unrated') return rating === 0;
    const [kind, value] = filter.split(':');
    return kind === 'exact' ? rating === Number(value) : rating >= Number(value);
  }
  function visibleStacks(ignoreSelection = false) {
    const rows = scopedPhotos(ignoreSelection), ids = new Set(rows.map(p => p.id));
    return state.reviewStacks.map(group => {
      const member_ids = group.member_ids.filter(id => ids.has(id));
      return {...group, member_ids, cover_id: member_ids.includes(group.cover_id) ? group.cover_id : member_ids[0]};
    }).filter(group => group.member_ids.length);
  }
  function visible(ignoreSelection = false) {
    const rows = scopedPhotos(ignoreSelection);
    if (!state.stackId) return rows;
    const group = visibleStacks(ignoreSelection).find(g => g.id === state.stackId);
    // Stale history/filter references must never strand an otherwise valid scope.
    return group ? rows.filter(p => group.member_ids.includes(p.id)) : rows;
  }
  function libraryFolderMode() {
    return (
      state.view === "library" &&
      state.libraryScope !== 'all' &&
      !state.identityId &&
      state.browse === "folders" &&
      state.person === "all"
    );
  }
  function libraryFolders() {
    if (!libraryFolderMode()) return [];
    const rows = visible(true);
    if(state.libraryScope==='identities')return state.identities.map(identity=>{
      const items=rows.filter(p=>p.identity_ids?.includes(identity.id));
      const cover=items.find(p=>p.id===identity.cover_photo_id);
      return {key:identity.id,label:identity.name,kind:'identity',identity:identity.id,count:items.length,examples:(cover?[cover,...items.filter(p=>p!==cover)]:items).slice(0,3)};
    });
    if (state.person === "all")
      return state.people.map((p) => {
        const items = rows.filter((row) => row.person_id === p.id);
        return {
          key: p.id,
          label: p.name,
          kind: "person",
          person: p.id,
          count: items.length,
          examples: items.slice(0, 3),
        };
      });
    return [
      ["pending", "选出原片"],
      ["edited", "已修原片"],
      ["exports", "成片"],
    ].map(([stage, label]) => ({
      key: stage,
      label,
      kind: "stage",
      stage,
      count: rows.filter((p) =>
        stage === "pending"
          ? !p.edited
          : stage === "edited"
            ? p.edited
            : p.primary_export_id,
      ).length,
    }));
  }
  function folderPaths() {
    const paths = new Set([""]);
    for (const p of state.sourcePhotos)
      for (const dir of sourceDirs(p)) {
        let parent = "";
        for (const part of dir.split("/").filter(Boolean)) {
          parent = parent ? parent + "/" + part : part;
          paths.add(parent);
        }
      }
    return [...paths].sort();
  }
  function childFolders() {
    if (state.view !== "sd" || state.sourceFolder === "*") return [];
    const prefix = state.sourceFolder ? state.sourceFolder + "/" : "";
    return folderPaths().filter(
      (p) =>
        p.startsWith(prefix) &&
        p !== state.sourceFolder &&
        !p.slice(prefix.length).includes("/"),
    );
  }
  function resetLibrarySelection() {
    state.selected.library.clear();
    state.anchor.library = null;
    state.current = null;
    state.lastOperation = null;
    state.onlySelected = false;
    state.stackId = null;
  }
  function current() {
    return visible().find((p) => p.id === state.current);
  }
  function assets(p) {
    return p.assets || p.files || [];
  }
  return {
    selected,
    basePhotos,
    sourceDirs,
    visible,
    scopedPhotos,
    visibleStacks,
    libraryFolderMode,
    libraryFolders,
    folderPaths,
    childFolders,
    resetLibrarySelection,
    current,
    assets,
  };
}
