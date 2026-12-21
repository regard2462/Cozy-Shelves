// Libraries that are larger than the book room (pure; the checks in app/src/ui/__tests__ use it without a browser).
// The walls hold some 3000 books. A larger library used to show one department at a time, and of a department larger
// than the room the rest of the books was left out. Now it is divided into halls:
//   mergeSmall   very many small departments (a calibre library sorted by authors has hundreds) share a bookcase, each
//                on shelves of its own: "Adams … Böll". Few departments stay as they are.
//   splitLarge   a department larger than the room goes over several halls: "Romane (2/3)"
//   divide       consecutive departments fill a hall as long as they fit
// The room shows one hall; the wheel, the directory and the way to a book switch it.
// A plan is { dep, rows: [{ shelf, first, ids }], cases } (layout.js planDepartment).

/** From this many departments on the small ones share a case. */
export const MANY_DEPARTMENTS = 24;
/** A department with at most this many shelves of books is small. */
const SMALL_ROWS = 3;

/** "Adams … Böll": what stands in a shared case. */
const spanName = (a, b) => (a === b ? a : `${a} … ${b}`);

/**
 * @param deps      the departments in their order (with the books they show)
 * @param rowsOf    (dep) → how many rows its shelves need
 * @param perCase   rows of a case
 */
export function mergeSmall(deps, rowsOf, perCase) {
  if (deps.length <= MANY_DEPARTMENTS) return deps;
  const out = [];
  let group = [], rows = 0;
  const close = () => {
    if (group.length === 1) out.push(group[0]);
    else if (group.length) {
      const a = group[0], b = group[group.length - 1];
      out.push({
        ...a, id: 'shared:' + a.id, name: spanName(a.name, b.name), nameEn: spanName(a.nameEn || a.name, b.nameEn || b.name),
        count: group.reduce((n, d) => n + (d.count || 0), 0), members: group.map((d) => ({ id: d.id, name: d.name, nameEn: d.nameEn || d.name })),
        // the department's name on its shelves; its own shelves follow one another without a label of theirs
        shelves: group.map((d) => ({
          name: d.name, key: d.name, seriesShelf: false,
          bookIds: d.shelves.flatMap((s) => s.bookIds), canonical: d.shelves.flatMap((s) => s.canonical || s.bookIds),
        })),
      });
    }
    group = []; rows = 0;
  };
  for (const d of deps) {
    const n = rowsOf(d);
    if (n > SMALL_ROWS) { close(); out.push(d); continue; }
    if (rows + n > perCase) close();
    group.push(d); rows += n;
  }
  close();
  return out;
}

/** The plans, those larger than the room in parts that fit (whole rows; a shelf may go on in the next part). */
export function splitLarge(plans, capacity, perCase) {
  const out = [];
  for (const p of plans) {
    if (p.cases <= capacity) { out.push(p); continue; }
    const size = capacity * perCase, n = Math.ceil(p.rows.length / size);
    for (let k = 0; k < n; k++) {
      const rows = p.rows.slice(k * size, (k + 1) * size), tag = ` (${k + 1}/${n})`;
      out.push({
        dep: { ...p.dep, id: `${p.dep.id}#${k + 1}`, name: p.dep.name + tag, nameEn: (p.dep.nameEn || p.dep.name) + tag, members: [{ id: p.dep.id, name: p.dep.name, nameEn: p.dep.nameEn || p.dep.name }], count: rows.reduce((a, r) => a + r.ids.length, 0) },
        rows, cases: Math.ceil(rows.length / perCase),
      });
    }
  }
  return out;
}

/** The plans in halls: consecutive ones together while their cases fit. */
export function divide(plans, capacity) {
  const halls = [];
  let cur = null, used = 0;
  for (const p of plans) {
    if (!cur || used + p.cases > capacity) { halls.push(cur = []); used = 0; }
    cur.push(p); used += p.cases;
  }
  return halls;
}

/** Does this department (a shared one, a part of one) answer to `name` (a name or an id)? */
export const answersTo = (dep, name) => !!name && (dep.name === name || dep.id === name || !!dep.members?.some((m) => m.name === name || m.id === name));

/** What the wheel and the directory show of the halls: [{ n, id, name, names: [every department], count, plans }]. */
export function describe(halls) {
  return halls.map((plans, i) => {
    const deps = plans.map((p) => p.dep), first = deps[0], last = deps[deps.length - 1];
    const from = (d, key) => (d.members && d.members.length > 1 ? d.members[0][key] : d[key] || d.name), to = (d, key) => (d.members && d.members.length > 1 ? d.members[d.members.length - 1][key] : d[key] || d.name);
    return { n: i + 1, id: 'hall:' + (i + 1), name: { de: spanName(from(first, 'name'), to(last, 'name')), en: spanName(from(first, 'nameEn'), to(last, 'nameEn')) }, count: deps.reduce((a, d) => a + (d.count || 0), 0), deps, ids: () => plans.flatMap((p) => p.rows.flatMap((r) => r.ids)) };
  });
}
/** The hall a department (name, id) or 'hall:n' stands in; `current` (the one shown so far) when there is none of that name. */
export function hallOf(halls, name, current = 0) {
  const byNumber = /^hall:(\d+)$/.exec(name || '');
  const clamp = (i) => Math.max(0, Math.min(halls.length - 1, i || 0));
  if (byNumber) return clamp(byNumber[1] - 1);
  const i = halls.findIndex((h) => h.deps.some((d) => answersTo(d, name)));
  return i >= 0 ? i : clamp(current);
}
