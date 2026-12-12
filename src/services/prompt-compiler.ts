type Part = string | false | undefined | 0;

// Accept only already selected material. Never parse user text to reorder sections.
export function compilePrompt(parts: { rules: Part[]; references?: Part[]; body?: Part[]; request?: Part[] }) {
  return [parts.rules, parts.references, parts.body, parts.request].flatMap(group => group ?? []).filter(Boolean).join('\n\n');
}
