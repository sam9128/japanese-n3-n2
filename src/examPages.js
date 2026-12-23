/**
 * An exam split into pages: one per 大問 on a full paper, one per section on the short
 * ones, whose 大問 hold only a question or two each. Rows keep the question's index in
 * the whole paper, because answers are stored by it.
 */
export function examPages(exam) {
  const pages = [];
  (exam?.questions || []).forEach((question, index) => {
    const name = exam.kind === "full" ? question.type : question.section;
    if (pages.at(-1)?.name !== name) pages.push({ name, section: question.section, rows: [] });
    pages.at(-1).rows.push({ question, index });
  });
  return pages;
}

/** Consecutive rows about the same passage, so the passage is printed once. */
export function passageGroups(rows) {
  const groups = [];
  for (const row of rows) {
    const passage = row.question.passage || "";
    if (!passage || groups.at(-1)?.passage !== passage) groups.push({ passage, rows: [] });
    groups.at(-1).rows.push(row);
  }
  return groups;
}
