import { createHash, randomBytes } from "node:crypto";
import { ConcurrencyError, defineCollection, NotFoundError, RuleError, type Actor, type Ports, type Language } from "@forecode/core";
import type { Apps } from "./apps.ts";
import { fill, textsOf, type IdentityConfig } from "./config.ts";

/**
 * People, admission, roles and sign-in links. Every change is also an event, by the person's random ID:
 * their address is only in the store, where it can be erased (docs/decisions/0003).
 */

export type Status = "requested" | "admitted" | "declined";

export interface Person {
  id: string;
  email: string;
  status: Status;
  roles: Record<string, string[]>;
  createdAt: string;
  /** When they first signed in to each app. */
  signedIn?: Record<string, string>;
}

export const people = defineCollection<Person>({
  name: "identity_person",
  key: "email",
  indexes: { id: {}, status: { order: "createdAt" } },
});

interface Link {
  hash: string;
  email: string;
  /** The OIDC interaction the link finishes. */
  uid: string;
  expiresAt: string;
  usedAt?: string;
}

const links = defineCollection<Link>({ name: "identity_link", key: "hash" });

export function normalizeEmail(email: string): string | undefined {
  const e = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254 ? e : undefined;
}

export function allowed(email: string, list: string[] = []): boolean {
  return list.some((entry) => {
    const a = entry.trim().toLowerCase();
    return a === "*" || a === email || (a.startsWith("@") && email.endsWith(a));
  });
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** A few requests per key in a quarter hour, in memory (one replica). */
class Limiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly now: () => number) {}
  take(key: string, max: number): boolean {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 15 * 60_000);
    const ok = recent.length < max;
    if (ok) recent.push(now);
    this.hits.set(key, recent);
    return ok;
  }
}

/** Someone with roles in an app; `signedInAt` is their first sign-in to it, null before. */
export interface AppPerson {
  id: string;
  email: string;
  roles: string[];
  signedInAt: string | null;
}

export type LinkResult = { person: Person } | { error: "invalid" | "used" | "expired" | "not_admitted" };

/** `apps`: the registered apps too, whose roles can be given; only the configured ones without it. */
export function identityPeople(ports: Ports, config: IdentityConfig, apps?: Apps) {
  const texts = textsOf(config);
  const minutes = config.linkMinutes ?? 15;
  const limiter = new Limiter(() => ports.clock.now().getTime());
  const persons = ports.store.collection(people);
  const now = () => ports.clock.now().toISOString();

  const record = (person: Person, type: string, payload: unknown, actor?: Actor) =>
    ports.log
      .readStream({ type: "person", id: person.id })
      .then((events) => ports.log.append({ type: "person", id: person.id }, [{ type, payload }], { expectedVersion: events.length, actor }));

  async function change(email: string, fn: (p: Person) => Person, type: string, payload: unknown, actor?: Actor) {
    const current = await persons.get({ email });
    if (!current) throw new NotFoundError(`${email} is not known`);
    const next = fn(current.value);
    await persons.put(next, { expectedVersion: current.version });
    await record(next, type, payload, actor);
    return next;
  }

  async function create(email: string, status: Status): Promise<Person> {
    const person: Person = { id: ports.ids.next(), email, status, roles: {}, createdAt: now() };
    try {
      await persons.put(person, { expectedVersion: 0 });
    } catch (error) {
      if (error instanceof ConcurrencyError) return (await persons.get({ email }))!.value;
      throw error;
    }
    await record(person, status === "admitted" ? "person.admitted" : "person.requested", {});
    return person;
  }

  return {
    get: async (email: string) => (await persons.get({ email }))?.value,
    byId: async (id: string) => (await persons.find({ id }, { limit: 1 })).items[0]?.value,
    list: async (status: Status) => (await persons.find({ status }, { order: "desc" })).items.map((i) => i.value),

    /**
     * Sends a sign-in link to an admitted person (admins and allowed addresses are admitted at once);
     * any other address becomes a request (admins get a mail). The caller answers the same in every
     * case, so nobody learns who is admitted.
     */
    async requestLink(rawEmail: string, uid: string, client: string, language?: Language): Promise<"sent" | "requested" | "ignored"> {
      const theirs = textsOf(config, language);
      const email = normalizeEmail(rawEmail);
      if (!email) throw new RuleError("invalid_email", theirs.invalidEmail);
      if (!limiter.take(`email:${email}`, 5) || !limiter.take(`client:${client}`, 30)) return "ignored";
      // Admins and allowed addresses are admitted at once, also when they asked before being listed.
      const atOnce = allowed(email, [...(config.admission.allow ?? []), ...config.admission.admins]);
      let person = await this.get(email);
      if (!person) person = await create(email, atOnce ? "admitted" : "requested");
      else if (person.status === "requested" && atOnce) person = await change(email, (p) => ({ ...p, status: "admitted" }), "person.admitted", {});
      if (person.status === "requested") {
        if (limiter.take(`request:${email}`, 1)) {
          await ports.mail.send({
            from: config.mailFrom,
            to: config.admission.admins,
            subject: fill(texts.requestSubject, { name: config.name, email }),
            text: fill(texts.requestText, { name: config.name, email }),
          });
        }
        return "requested";
      }
      if (person.status !== "admitted") return "ignored";
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(ports.clock.now().getTime() + minutes * 60_000).toISOString();
      await ports.store.collection(links).put({ hash: hash(token), email, uid, expiresAt }, { expectedVersion: 0 });
      const link = `${config.issuer}/interaction/${uid}/link/${token}`;
      await ports.mail.send({
        from: config.mailFrom,
        to: [email],
        subject: fill(theirs.mailSubject, { name: config.name }),
        text: fill(theirs.mailText, { name: config.name, link, minutes }),
        html: `<p>${fill(theirs.confirm, { name: config.name })}:</p><p><a href="${link}">${theirs.confirmButton}</a></p>`,
      });
      return "sent";
    },

    /** Uses a link once: concurrent uses race on the version, only one wins. */
    async useLink(token: string, uid: string): Promise<LinkResult> {
      const store = ports.store.collection(links);
      const found = await store.get({ hash: hash(token) });
      if (!found || found.value.uid !== uid) return { error: "invalid" };
      if (found.value.usedAt) return { error: "used" };
      if (found.value.expiresAt < now()) return { error: "expired" };
      try {
        await store.put({ ...found.value, usedAt: now() }, { expectedVersion: found.version });
      } catch (error) {
        if (error instanceof ConcurrencyError) return { error: "used" };
        throw error;
      }
      const person = await this.get(found.value.email);
      if (person?.status !== "admitted") return { error: "not_admitted" };
      await record(person, "person.signed_in", {});
      return { person };
    },

    /** Notes the first sign-in of a person to an app; later ones change nothing. */
    async signedIn(id: string, app: string): Promise<void> {
      const person = await this.byId(id);
      if (!person || person.signedIn?.[app]) return;
      await change(person.email, (p) => ({ ...p, signedIn: { ...p.signedIn, [app]: now() } }), "person.app_entered", { app });
    },

    /** An admin admits a request, or invites someone directly. */
    async admit(rawEmail: string, actor?: Actor): Promise<Person> {
      const email = normalizeEmail(rawEmail);
      if (!email) throw new RuleError("invalid_email", texts.invalidEmail);
      if (!(await this.get(email))) await create(email, "requested");
      return change(email, (p) => ({ ...p, status: "admitted" }), "person.admitted", {}, actor);
    },

    decline: (email: string, actor?: Actor) => change(email, (p) => ({ ...p, status: "declined" }), "person.declined", {}, actor),

    /** Erases a person and their sign-in links; their events stay, without an address. */
    async erase(rawEmail: string, actor?: Actor): Promise<boolean> {
      const email = normalizeEmail(rawEmail) ?? rawEmail;
      const person = await this.get(email);
      if (!person) return false;
      const open = ports.store.collection(links);
      const theirs: string[] = [];
      for (let after: string | undefined, first = true; first || after; first = false) {
        const page = await open.scan({ limit: 500, ...(after ? { after } : {}) });
        for (const { value } of page.items) if (value.email === email) theirs.push(value.hash);
        after = page.next;
      }
      for (const hash of theirs) await open.delete({ hash });
      await persons.delete({ email });
      await record(person, "person.erased", {}, actor);
      return true;
    },

    async grant(email: string, app: string, roles: string[], actor?: Actor): Promise<Person> {
      const known = config.apps?.[app]?.roles ?? (await apps?.get(app))?.roles;
      if (!known) throw new RuleError("unknown_app", `The app "${app}" is not configured.`);
      const unknown = roles.filter((r) => !known.includes(r));
      if (unknown.length) throw new RuleError("unknown_role", `Unknown roles for ${app}: ${unknown.join(", ")}`);
      return change(email, (p) => ({ ...p, roles: { ...p.roles, [app]: roles } }), "person.roles_granted", { app, roles }, actor);
    },

    /** The admitted people with roles in the app, by address: their roles in it only, not in other apps. */
    async ofApp(app: string): Promise<AppPerson[]> {
      const out: AppPerson[] = [];
      let after: string | undefined;
      do {
        const page = await persons.find({ status: "admitted" }, { after, limit: 200 });
        for (const { value: p } of page.items) if (p.roles[app]?.length) out.push({ id: p.id, email: p.email, roles: p.roles[app]!, signedInAt: p.signedIn?.[app] ?? null });
        after = page.next;
      } while (after);
      return out.sort((a, b) => a.email.localeCompare(b.email));
    },

    /**
     * Gives someone access to an app with these roles in one step: an unknown or waiting address is
     * admitted. No roles take the access to the app; the person stays admitted.
     */
    async access(rawEmail: string, app: string, roles: string[], actor?: Actor): Promise<Person> {
      const email = normalizeEmail(rawEmail);
      if (!email) throw new RuleError("invalid_email", texts.invalidEmail);
      if (roles.length && (await this.get(email))?.status !== "admitted") await this.admit(email, actor);
      if (!roles.length && !(await this.get(email))) throw new NotFoundError(`${email} is not known`);
      return this.grant(email, app, [...new Set(roles)], actor);
    },
  };
}

export type People = ReturnType<typeof identityPeople>;
