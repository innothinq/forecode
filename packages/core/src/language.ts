/** The languages forecode itself speaks; a service's own texts are its own. */
export type Language = "en" | "de";

/** What the caller reads best, by `Accept-Language`; English when it names neither. */
export function languageOf(accept: string | null | undefined, fallback: Language = "en"): Language {
  const wanted = (accept ?? "")
    .split(",")
    .map((part, i) => {
      const [tag = "", ...params] = part.trim().toLowerCase().split(";");
      const q = Number(params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find((v) => v !== undefined) ?? 1);
      return { language: tag.split("-")[0], q, i };
    })
    .filter((w) => (w.language === "en" || w.language === "de") && w.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  return (wanted[0]?.language as Language | undefined) ?? fallback;
}

const MESSAGES = {
  unauthenticated: { en: "Please sign in.", de: "Bitte anmelden." },
  invalidJson: { en: "The request is not valid JSON.", de: "Die Anfrage ist kein gültiges JSON." },
  noFunction: { en: "There is no such function.", de: "Diese Funktion gibt es nicht." },
  conflict: { en: "Someone else has changed this in the meantime. Please reload.", de: "Inzwischen hat jemand anderes geändert. Bitte neu laden." },
  internal: { en: "An unexpected error occurred.", de: "Ein unerwarteter Fehler ist aufgetreten." },
} as const;

/** A message of forecode's own, in the language of the request. Programs go by the `error` code beside it. */
export function messageFor(key: keyof typeof MESSAGES, request?: { headers: { get(name: string): string | null } }): string {
  return MESSAGES[key][languageOf(request?.headers.get("accept-language"))];
}
