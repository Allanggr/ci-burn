// The glob matcher for paths filters, with dorny/paths-filter's semantics: `**` crosses
// directories, `*` and `?` stay inside one, `{a,b}` alternates, `[...]` is a class, and dot
// files match (`dot: true`). Node's path.matchesGlob skips dot files, hence this one.

export function globToRegExp(glob: string): RegExp {
  let re = "^";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // `**/` matches zero or more directories; a trailing `**` matches the rest.
        const slash = glob[i + 2] === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) { re += "\\{"; continue; }
      re += "(?:" + glob.slice(i + 1, end).split(",").map((s) => globToRegExp(s).source.slice(1, -1)).join("|") + ")";
      i = end;
    } else if (c === "[") {
      const end = glob.indexOf("]", i);
      if (end < 0) { re += "\\["; continue; }
      re += "[" + glob.slice(i + 1, end).replace(/^!/, "^") + "]";
      i = end;
    } else re += c.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return new RegExp(re + "$");
}

/** True when `path` matches any positive pattern and no negative (`!…`) one; a pattern without a slash matches a basename anywhere. */
export function matchesAny(path: string, patterns: string[]): boolean {
  let matched = false;
  for (const p of patterns) {
    const negative = p.startsWith("!");
    const pattern = negative ? p.slice(1) : p;
    const re = globToRegExp(pattern.includes("/") ? pattern : `**/${pattern}`);
    if (re.test(path)) matched = !negative;
  }
  return matched;
}
