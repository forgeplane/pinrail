// The headings of CHANGELOG.md, which give each release its version and date:
//
//   ## [0.9.0] - 2026-12-27

/**
 * The changelog `text` with `date`, as YYYY-MM-DD, in the heading of
 * `version`. A heading that has a date stays as it is.
 */
export function dateRelease(text, version, date) {
  const heading = `## [${version}]`;
  return text
    .split("\n")
    .map((line) => (line.trimEnd() === heading ? `${heading} - ${date}` : line))
    .join("\n");
}
