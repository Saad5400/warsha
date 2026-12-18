// @ts-check
/** Memory as Linux sees it: what the box has free (earlyoom's view) and what one browser uses. */
import { readdirSync, readFileSync } from 'node:fs'

/** MemTotal / MemAvailable in MB, from /proc/meminfo (null off Linux). */
export function systemMemory() {
  try {
    const text = readFileSync('/proc/meminfo', 'utf8')
    const kb = (/** @type {string} */ k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? NaN)
    return { totalMb: Math.round(kb('MemTotal') / 1024), availableMb: Math.round(kb('MemAvailable') / 1024) }
  } catch {
    return null
  }
}

/**
 * Every process: pid → { ppid, rssKb, cmd }.
 * @returns {Map<number, { ppid: number, rssKb: number, cmd: string }>}
 */
function processes() {
  const out = new Map()
  let pids = []
  try {
    pids = readdirSync('/proc').filter((d) => /^\d+$/.test(d))
  } catch {
    return out
  }
  for (const d of pids) {
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8')
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
      const rssKb = Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${d}/status`, 'utf8'))?.[1] ?? 0)
      const cmd = readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' ')
      out.set(Number(d), { ppid, rssKb, cmd })
    } catch {
      // the process ended while being read
    }
  }
  return out
}

/**
 * The browser using this profile (its main process: the one with `--user-data-dir=<profile>` and no
 * `--type=`) and every process under it, with their RSS summed (shared pages are counted per process,
 * so this is an upper bound — the number earlyoom would free by killing them all).
 * @param {string} profile
 */
export function browserMemory(profile) {
  const ps = processes()
  const root = [...ps].find(([, p]) => p.cmd.includes(`--user-data-dir=${profile}`) && !p.cmd.includes('--type='))
  if (!root) return null
  /** @type {Set<number>} */
  const tree = new Set([root[0]])
  for (let grew = true; grew; ) {
    grew = false
    for (const [pid, p] of ps) if (!tree.has(pid) && tree.has(p.ppid)) { tree.add(pid); grew = true }
  }
  let kb = 0
  for (const pid of tree) kb += ps.get(pid)?.rssKb ?? 0
  return { pid: root[0], processes: tree.size, rssMb: Math.round(kb / 1024) }
}
