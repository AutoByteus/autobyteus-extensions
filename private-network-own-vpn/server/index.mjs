// The Your VPN extension's server part (id `private-network-own-vpn`; AutoByteus extension contract, version 2, §4;
// `provides: "private-network"`, `networkKind: "routed"`, autobyteus-736).
//
// Your VPN uses the VPN this computer is already on (WireGuard, OpenVPN, …): the owner's VPN app keeps the connection,
// nothing is downloaded or run. AutoByteus core owns the VPN facts (`ctx.hostNetwork.vpns()`: the connected VPNs with
// their address, network and the ranges admission may accept) and does admission, discovery and addressing itself;
// this part only keeps which VPN the owner chose and answers the routed role (design C-2): `status`, `useNetwork`,
// `stopUsing`. One self-contained module: Node built-ins only.
//
// ctx.dir holds:
//   choice.json   the owner's choice: { "range": "10.77.0.0/24" }, or { "address": "10.77.0.2" } when the VPN does not
//                 say its network, with `last` (the chosen VPN's address, network and interface when last connected),
//                 which the page shows while the VPN app is off (VIS-020). Kept while the VPN is disconnected (the
//                 node uses it again when it reconnects); removed with the extension's folder (REQ-008).
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/** The approved wording (UI/UX spec own-vpn-736; the design's VPN_TEXT). The card's status line shows it. */
export const TEXT = Object.freeze({
  off: 'Your VPN is installed but turned off on this node.',
  noVpn: 'No VPN found on this computer. Connect your VPN app.',
  vpnOff: 'Your VPN app is not connected on this computer.',
  found: (address) => `Connected to a VPN at ${address}. Use it in Nodes → Private network.`,
  foundSeveral: (count) => `Connected to ${count} VPNs. Choose one in Nodes → Private network.`,
  changed: (previous, address) => `The VPN this node used (${previous}) is not connected. A different VPN is connected at ${address}: choose it in Nodes → Private network.`,
  using: (address, range) => (range ? `Using your VPN: ${address} on ${range}.` : `Using your VPN: ${address}.`),
  noHostNetwork: 'This AutoByteus does not give Your VPN this computer’s network. Update AutoByteus.',
})

let wanted = false

const choiceFile = (ctx) => path.join(ctx.dir, 'choice.json')
const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 64

const factsOf = (value) => (text(value?.address) && text(value?.interface) && (value.range === null || text(value.range))
  ? { address: value.address, range: value.range, interface: value.interface } : null)

/** The stored choice `{ chosen, last }`; `chosen` null: none, or a file this part did not write. */
async function readChoice(ctx) {
  let value
  try { value = JSON.parse(await fs.readFile(choiceFile(ctx), 'utf8')) } catch { return { chosen: null, last: null } }
  const chosen = text(value?.range) ? { range: value.range } : text(value?.address) ? { address: value.address } : null
  return { chosen, last: chosen ? factsOf(value.last) : null }
}

/** Stores the choice of a connected VPN: by its network, or by its address when its network is not known. */
async function writeChoice(ctx, vpn) {
  await fs.mkdir(ctx.dir, { recursive: true })
  const choice = vpn.range ? { range: vpn.range } : { address: vpn.address }
  // A name of its own per write: two status reads that both record new facts (a renumbered utun) never share one.
  const temporary = `${choiceFile(ctx)}.${randomUUID()}.tmp`
  await fs.writeFile(temporary, `${JSON.stringify({ ...choice, last: vpn })}\n`)
  await fs.rename(temporary, choiceFile(ctx))
}
const sameFacts = (a, b) => a !== null && a.address === b.address && a.range === b.range && a.interface === b.interface

/** The connected VPNs, from core (the extension never reads or classifies interfaces itself). */
async function vpnsOf(ctx) {
  if (typeof ctx.hostNetwork?.vpns !== 'function') throw new Error(TEXT.noHostNetwork)
  const vpns = await ctx.hostNetwork.vpns()
  return vpns.map((vpn) => ({ address: vpn.address, range: vpn.range ?? null, interface: vpn.interface }))
}

/** The VPN a choice names: by its network, or by its address when the network was not known. */
const matching = (choice, vpns) => (choice === null ? null
  : vpns.find((vpn) => ('range' in choice ? vpn.range === choice.range : vpn.address === choice.address)) ?? null)
const shownChoice = (choice) => ('range' in choice ? choice.range : choice.address)

/**
 * The routed role's `status` (C-2: state, message, machine, chosen, network) with `view`, what this extension's own
 * page shows (UIS-003). Core classifies the app's card itself from `chosen`, `network` and its own VPN facts (C-2a).
 */
async function statusOf(ctx) {
  const [{ chosen, last }, vpns] = await Promise.all([readChoice(ctx), vpnsOf(ctx)])
  const network = matching(chosen, vpns)
  const answer = (state, message, view) => ({ state, message, machine: null, chosen, network, view })
  if (network) {
    // The same network may come back on another interface or address (macOS numbers `utun` anew): kept for the page.
    if (!sameFacts(last, network)) await writeChoice(ctx, network)
    const alsoConnected = vpns.filter((vpn) => vpn !== network)
    return answer('joined', TEXT.using(network.address, network.range), { state: 'using', vpn: network, alsoConnected })
  }
  if (chosen && vpns.length) {
    const previous = shownChoice(chosen)
    return answer('notJoined', TEXT.changed(previous, vpns[0].address), { state: 'changed', previous, offers: vpns })
  }
  if (chosen) return answer('unreachable', TEXT.vpnOff, { state: 'vpnOff', previous: shownChoice(chosen), vpn: last })
  if (!vpns.length) return answer('notJoined', TEXT.noVpn, { state: 'noVpn' })
  const message = vpns.length > 1 ? TEXT.foundSeveral(vpns.length) : TEXT.found(vpns[0].address)
  return answer('notJoined', message, { state: 'found', offers: vpns })
}

export default {
  /** Nothing to download: the owner's VPN app keeps the connection. */
  async install(ctx) {
    await fs.mkdir(ctx.dir, { recursive: true })
    ctx.log('install: nothing to download; Your VPN uses the VPN this computer is on')
  },

  async start() {
    wanted = true
  },

  /** The card's status line: ready while the chosen VPN is connected. Not set up (contract 6) until one is chosen. */
  async status(ctx) {
    const needsSetup = (await readChoice(ctx)).chosen === null
    if (!wanted) return { ready: false, message: TEXT.off, needsSetup }
    try {
      const status = await statusOf(ctx)
      return { ready: status.state === 'joined', message: status.message, needsSetup }
    } catch (error) {
      return { ready: false, message: error.message, needsSetup }
    }
  },

  async stop() {
    wanted = false
  },

  actions: {
    /** The role (node) and the page. */
    async status(ctx) { return statusOf(ctx) },
    /** The owner chose a connected VPN (Nodes → Private network, or the provider switch): stored by its network. */
    async useNetwork(ctx, input) {
      const address = typeof input?.json?.address === 'string' ? input.json.address.trim() : ''
      const vpn = (await vpnsOf(ctx)).find((candidate) => candidate.address === address)
      if (!vpn) throw new Error(TEXT.vpnOff)
      await writeChoice(ctx, vpn)
      ctx.log(`use: the VPN at ${vpn.address}${vpn.range ? ` on ${vpn.range}` : ''} (${vpn.interface})`)
      ctx.hostNetwork.changed()
      return statusOf(ctx)
    },
    /** The owner stopped using the network (the page's Stop using): the choice is forgotten. */
    async stopUsing(ctx) {
      await fs.rm(choiceFile(ctx), { force: true })
      ctx.log('stop: no VPN is used')
      ctx.hostNetwork?.changed()
      return statusOf(ctx)
    },
  },
}
