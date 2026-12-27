// [cc/ext] "일부 자동 허용" (pure; docs/plans/2026-12-28-external-tools-2b.md 3절 다 + 검토 반영): what the gate remembers of ONE run, only in
// memory, and what an object must still be like to be moved without a card. Which changes can be automatic at all: ExtToolDef.auto.
// Asked and counted in ./hub.ts sendNow, right before the change is sent. Whatever is not certain gets a card.
import type { ExtArgs } from './servers/toolCore'

/** changes without a card in one run, whatever comes of them. Fixed here on purpose: no setting makes it more */
export const AUTO_MAX = 30

/** An object without anything of its own in it, as it was just read. node = everything the hierarchy lists of it */
export interface Plain {
  node: string
  position: readonly number[]
  rotation: readonly number[]
  scale: readonly number[]
}
export interface OwnObject {
  look: Plain
  /** the values it was made with */
  made: ExtArgs
  /** this start of the editor and its script reloads: with other ones the number may be another object's */
  editor: string
  loads: number
  /** the scene, as StateNow.scene.place */
  place: string
}
export interface AutoDone {
  make: number
  move: number
  /** sent, but what came of it is not known */
  unsure: number
}

export class AutoRun<S = unknown> {
  readonly session: S
  /** counted right before one is sent. Never given back */
  sent = 0
  /** a change of this run has a result nobody knows, or it ran a menu: only cards from then on. (Not Locks.unsure: looking again
   *  does not settle this) */
  stopped = false
  /** by number: made by this run, and still just as this run left them. One that was another one once never comes back */
  readonly own = new Map<string, OwnObject>()
  readonly done: AutoDone = { make: 0, move: 0, unsure: 0 }
  ended = false

  constructor(session: S) {
    this.session = session
  }

  /** The look at an object right before it would be moved failed: it is none of these any more. id = '' when it was not known yet
   *  which one the handle names: then every one it may be (an object of a run lies at the top, under the name it was made with) */
  forget(id: string, handle: string): void {
    if (id) return void this.own.delete(id)
    for (const [k, o] of [...this.own]) if (!handle.startsWith('/') || handle === `/${String(o.made.name)}`) this.own.delete(k)
  }

  /** why it asks from now on ('' = it does not) */
  get over(): '' | 'unsure' | 'limit' {
    return this.stopped ? 'unsure' : this.sent >= AUTO_MAX ? 'limit' : ''
  }
}

/** Unity keeps fractions in 32 bits */
const same = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((x, i) => Math.fround(x) === Math.fround(b[i]))
const sameLook = (a: Plain, b: Plain): boolean => a.node === b.node && same(a.position, b.position) && same(a.rotation, b.rotation) && same(a.scale, b.scale)

/** Is it still the very object, in every point that is looked at? */
export const unchanged = (o: OwnObject, now: { look: Plain | null; editor: string; loads: number; place: string }): boolean =>
  !!now.look && !!now.editor && o.editor === now.editor && o.loads === now.loads && o.place === now.place && sameLook(o.look, now.look)

/** After it was moved: what was sent is so, and nothing else is another one. (A turn is sent as degrees and read as another kind of
 *  number: that one is taken as it is.) */
export function movedOnly(before: Plain, now: Plain, sent: ExtArgs): boolean {
  const is = (k: 'position' | 'scale'): boolean => same(now[k], Array.isArray(sent[k]) ? (sent[k] as number[]) : before[k])
  return before.node === now.node && is('position') && is('scale') && (sent.rotation !== undefined || same(before.rotation, now.rotation))
}
