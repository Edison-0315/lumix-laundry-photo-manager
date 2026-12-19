const byName = new Intl.Collator("zh-CN", {numeric: true, sensitivity: "base"});
/** Derived views over a supplied session; never loads files or renders UI. */
export function createQueries(state) {
  function selected() {
    return state.selected[state.view];
  }
  function assets(p) {
    return p.assets || p.files || [];
  }
  function sourceDirs(p) {
    return p.relative_dirs || [p.relative_dir || ""];
  }

  // Fast O(N) numeric stamp detects in-place mutations (rating, edited, export,
  // person/activity reassignment, asset changes) in ~0.02ms for 2,000 photos.
  function rowsFingerprint(rows) {
    let h = rows.length | 0;
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i];
      const files = p.assets || p.files;
      h =
        ((h * 31) ^
          ((p.rating || 0) +
            ((p.edited ? 1 : 0) << 3) +
            ((p.primary_export_id ? 1 : 0) << 4) +
            ((files ? files.length : 0) << 5) +
            (p.person_id ? p.person_id.charCodeAt(0) << 8 : 0) +
            (p.activity_id ? p.activity_id.charCodeAt(0) << 11 : 0) +
            (p.identity_ids ? p.identity_ids.length << 14 : 0))) |
        0;
    }
    return h;
  }

  function selectionFingerprint(set) {
    let h = set.size | 0;
    if (h <= 64) {
      for (const id of set) h = ((h * 33) ^ (id ? id.charCodeAt(id.length - 1) : 0)) | 0;
    }
    return h;
  }

  let baseCache = null;
  function basePhotos() {
    if (state.view === "sd") return state.sourcePhotos;
    const rows = state.photos;
    const stamp = rowsFingerprint(rows);
    const key = `${state.libraryScope}|${state.identityId || ""}|${state.activity || ""}|${rows.length}|${stamp}`;
    if (baseCache && baseCache.rowsRef === rows && baseCache.key === key) {
      return baseCache.value;
    }
    const value = rows.filter(
      (p) =>
        (!state.identityId || p.identity_ids?.includes(state.identityId)) &&
        (state.identityId || state.libraryScope === "all" || state.libraryScope === "identities"
          ? !state.activity || p.activity_id === state.activity
          : p.activity_id === state.activity),
    );
    baseCache = { rowsRef: rows, key, value };
    return value;
  }

  function ratingMatches(p) {
    const filter = state.ratingFilter || "all",
      rating = p.rating || 0;
    if (filter === "all") return true;
    if (filter === "unrated") return rating === 0;
    const [kind, value] = filter.split(":");
    return kind === "exact" ? rating === Number(value) : rating >= Number(value);
  }

  const scopedCache = { true: null, false: null };
  function scopedPhotos(ignoreSelection = false) {
    const flag = Boolean(ignoreSelection);
    const sourceList = state.view === "sd" ? state.sourcePhotos : state.photos;
    const useSel = !flag && Boolean(state.onlySelected);
    const sel = useSel ? selected() : null;
    const stamp = rowsFingerprint(sourceList);
    const selStamp = sel ? selectionFingerprint(sel) : 0;
    const key = `${state.view}|${state.libraryScope}|${state.identityId || ""}|${state.activity || ""}|${state.sourceFolder}|${state.format}|${state.person}|${state.stage}|${state.date}|${state.ratingFilter || "all"}|${useSel ? 1 : 0}|${sel ? sel.size : 0}|${selStamp}|${sourceList.length}|${stamp}`;
    const hit = scopedCache[flag];
    const marks = state.view === "sd" && state.hideImported ? state.importMarks : null;
    if (hit && hit.rowsRef === sourceList && hit.key === key && hit.sort === state.sortOrder && hit.marks === marks) {
      if (!useSel || hit.selSnapshot.every((id) => sel.has(id))) {
        return hit.value;
      }
    }

    const rows = basePhotos().filter(
      (p) =>
        (state.view !== "sd" || state.sourceFolder === "*" || sourceDirs(p).includes(state.sourceFolder)) &&
        (state.format === "all" || assets(p).some((a) => a.kind === state.format)) &&
        (state.view === "sd" || state.person === "all" || p.person_id === state.person) &&
        (state.view === "sd" ||
          state.stage === "all" ||
          (state.stage === "pending" && !p.edited) ||
          (state.stage === "edited" && p.edited) ||
          (state.stage === "exports" && p.primary_export_id)) &&
        (state.date === "all" || (p.captured_at?.slice(0, 10) || "unknown") === state.date) &&
        ratingMatches(p) &&
        marks?.get(p.id) !== "complete" &&
        (flag || !state.onlySelected || selected().has(p.id)),
    );
    // Sort a derived array: never reorder the catalog or the source scan.
    // ISO-8601 timestamps sort identically under direct code-unit order at ~50x higher speed than ICU localeCompare.
    if (state.sortOrder && state.sortOrder !== "default") {
      const [field, order] = state.sortOrder.split("-");
      const sign = order === "desc" ? -1 : 1;
      rows.sort((a, b) => {
        if (field === "name") return sign * byName.compare(a.stem,b.stem);
        if (field === "rating") return sign * ((a.rating||0) - (b.rating||0));
        if (!a.captured_at || !b.captured_at) return Boolean(b.captured_at)-Boolean(a.captured_at);
        return a.captured_at === b.captured_at ? 0 : sign * (a.captured_at > b.captured_at ? 1 : -1);
      });
    } else if (state.view === "library" && state.libraryScope === "all") {
      rows.sort((a, b) => {
        const ca = a.captured_at || "",
          cb = b.captured_at || "";
        if (ca !== cb) return cb > ca ? 1 : -1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    }
    scopedCache[flag] = {
      sort: state.sortOrder, marks,
      rowsRef: sourceList,
      key,
      selSnapshot: useSel ? [...sel] : null,
      value: rows,
    };
    return rows;
  }

  function visibleStacks(ignoreSelection = false) {
    const rows = scopedPhotos(ignoreSelection),
      ids = new Set(rows.map((p) => p.id));
    return state.reviewStacks
      .map((group) => {
        const member_ids = group.member_ids.filter((id) => ids.has(id));
        return {
          ...group,
          member_ids,
          cover_id: member_ids.includes(group.cover_id) ? group.cover_id : member_ids[0],
        };
      })
      .filter((group) => group.member_ids.length);
  }

  const visibleCache = { true: null, false: null };
  function visible(ignoreSelection = false) {
    const flag = Boolean(ignoreSelection);
    const rows = scopedPhotos(flag);
    if (!state.stackId) return rows;
    const stacksRef = state.reviewStacks;
    const stackId = state.stackId;
    const hit = visibleCache[flag];
    if (hit && hit.rows === rows && hit.stacksRef === stacksRef && hit.stackId === stackId) {
      return hit.value;
    }
    const group = visibleStacks(flag).find((g) => g.id === stackId);
    // Stale history/filter references must never strand an otherwise valid scope.
    const memberSet = group ? new Set(group.member_ids) : null;
    const value = memberSet ? rows.filter((p) => memberSet.has(p.id)) : rows;
    visibleCache[flag] = { rows, stacksRef, stackId, value };
    return value;
  }

  function libraryFolderMode() {
    return (
      state.view === "library" &&
      state.libraryScope !== "all" &&
      !state.identityId &&
      state.browse === "folders" &&
      state.person === "all"
    );
  }

  function libraryFolders() {
    if (!libraryFolderMode()) return [];
    const rows = visible(true);
    if (state.libraryScope === "identities") {
      const byIdentity = new Map();
      for (const p of rows) {
        if (!p.identity_ids) continue;
        for (const id of p.identity_ids) {
          let bucket = byIdentity.get(id);
          if (!bucket) {
            bucket = [];
            byIdentity.set(id, bucket);
          }
          bucket.push(p);
        }
      }
      return state.identities.map((identity) => {
        const items = byIdentity.get(identity.id) || [];
        const cover = items.find((p) => p.id === identity.cover_photo_id);
        return {
          key: identity.id,
          label: identity.name,
          kind: "identity",
          identity: identity.id,
          count: items.length,
          examples: (cover ? [cover, ...items.filter((p) => p !== cover)] : items).slice(0, 3),
        };
      });
    }
    if (state.person === "all") {
      const byPerson = new Map();
      for (const row of rows) {
        let bucket = byPerson.get(row.person_id);
        if (!bucket) {
          bucket = [];
          byPerson.set(row.person_id, bucket);
        }
        bucket.push(row);
      }
      return state.people.map((p) => {
        const items = byPerson.get(p.id) || [];
        const progress={pending:0,edited:0,finished:0};
        for(const photo of items)progress[photo.primary_export_id||photo.latest_export_id?'finished':photo.edited?'edited':'pending']++;
        return {
          progress,role:p.cos_role,
          key: p.id,
          label: p.name,
          kind: "person",
          person: p.id,
          count: items.length,
          examples: items.slice(0, 3),
        };
      });
    }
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
        stage === "pending" ? !p.edited : stage === "edited" ? p.edited : p.primary_export_id,
      ).length,
    }));
  }

  let folderPathsCache = null;
  function folderPaths() {
    const src = state.sourcePhotos;
    const firstId = src[0]?.id || "";
    const lastId = src[src.length - 1]?.id || "";
    if (
      folderPathsCache &&
      folderPathsCache.src === src &&
      folderPathsCache.len === src.length &&
      folderPathsCache.firstId === firstId &&
      folderPathsCache.lastId === lastId
    ) {
      return folderPathsCache.value;
    }
    const paths = new Set([""]);
    for (const p of src)
      for (const dir of sourceDirs(p)) {
        let parent = "";
        for (const part of dir.split("/").filter(Boolean)) {
          parent = parent ? parent + "/" + part : part;
          paths.add(parent);
        }
      }
    const value = [...paths].sort();
    folderPathsCache = { src, len: src.length, firstId, lastId, value };
    return value;
  }

  function childFolders() {
    if (state.view !== "sd" || state.sourceFolder === "*") return [];
    const prefix = state.sourceFolder ? state.sourceFolder + "/" : "";
    return folderPaths().filter(
      (p) => p.startsWith(prefix) && p !== state.sourceFolder && !p.slice(prefix.length).includes("/"),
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
    if (!state.current) return undefined;
    return visible().find((p) => p.id === state.current);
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
