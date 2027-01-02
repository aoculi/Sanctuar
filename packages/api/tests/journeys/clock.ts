/**
 * Move the clock of this process forward, without waiting. Timers are not affected.
 * Used by the API below and by the extension's journeys, which run on the same time.
 */
const RealDate = Date
let offset = 0

export function installClock() {
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, self) =>
      Reflect.construct(
        target,
        args.length ? args : [RealDate.now() + offset],
        self
      ),
    apply: () => new RealDate(RealDate.now() + offset).toString(),
    get: (target, key) =>
      key === 'now'
        ? () => RealDate.now() + offset
        : Reflect.get(target, key, target)
  })
}

export function removeClock() {
  globalThis.Date = RealDate
  offset = 0
}

export function moveClock(ms: number) {
  offset += ms
}
