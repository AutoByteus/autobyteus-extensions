// The extension package layout and description rules (AutoByteus extension contract, versions 1 to 7, §1 and §2).
import fs from 'node:fs/promises'
import path from 'node:path'

export const DESCRIPTION_FIELDS = [
  'id', 'name', 'description', 'version', 'contractVersion', 'offeredOn', 'provides', 'networkKind', 'needsHostNetwork', 'ownerRun', 'platforms',
  'translations',
]

/** Checks an `extension.json` the way AutoByteus reads it; returns the description. */
export function checkDescription(description, where) {
  const problems = []
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(description?.id ?? '')) problems.push('id')
  if (typeof description?.name !== 'string' || !description.name.trim()) problems.push('name')
  if (typeof description?.description !== 'string') problems.push('description')
  if (!/^\d+\.\d+\.\d+$/.test(description?.version ?? '')) problems.push('version')
  if (!Number.isInteger(description?.contractVersion)) problems.push('contractVersion')
  if (!['desktop-node', 'every-node'].includes(description?.offeredOn)) problems.push('offeredOn')
  if (!Array.isArray(description?.platforms) || !description.platforms.every((value) => typeof value === 'string')) problems.push('platforms')
  // Version 2 (autobyteus-736): a routed network provider uses the computer's own VPN; an older AutoByteus cannot run it.
  if (description?.networkKind !== undefined && (description.networkKind !== 'routed' || description.provides !== 'private-network' || description.contractVersion < 2)) {
    problems.push('networkKind')
  }
  if (description?.needsHostNetwork !== undefined && (typeof description.needsHostNetwork !== 'boolean' || description.contractVersion < 2)) {
    problems.push('needsHostNetwork')
  }
  // Version 6 (autobyteus-945): a network whose server is one of the owner's computers, set up on the extension's page.
  if (description?.ownerRun !== undefined && (typeof description.ownerRun !== 'boolean' || description.provides !== 'private-network' || description.contractVersion < 6)) {
    problems.push('ownerRun')
  }
  // A role a node fills (autobyteus-661); `computer-engine` needs contract version 4 (autobyteus-808: `start`'s folders
  // carry `mountPoint`), so an older AutoByteus, which would send the broad roots, shows "Needs a newer AutoByteus".
  // `shared-file-system` needs contract version 5 (autobyteus-834: streams between the owner's nodes).
  // `desktop-control` needs contract version 7 (autobyteus-60): an AutoByteus at 6 would show it on with no tools.
  if (description?.provides !== undefined && !(description.provides === 'private-network'
    || (description.provides === 'computer-engine' && description.contractVersion >= 4)
    || (description.provides === 'shared-file-system' && description.contractVersion >= 5)
    || (description.provides === 'desktop-control' && description.contractVersion >= 7))) {
    problems.push('provides')
  }
  if (problems.length) throw new Error(`${where}: invalid ${problems.join(', ')}`)
  return description
}

/** The description fields only, in a stable form, for comparing a package with its catalog entry. */
export const canonicalDescription = (value) => JSON.stringify(DESCRIPTION_FIELDS.map((field) => value?.[field] ?? null))

/**
 * Every file of an extension folder that goes into its package: extension.json, server/index.mjs, ui/**. From contract
 * version 7 the package holds all of server/**: the program files that server/index.mjs starts.
 */
export async function packageFiles(folder) {
  const description = await fs.readFile(path.join(folder, 'extension.json'))
  const files = [{ name: 'extension.json', data: description }]
  const walk = async (relative) => {
    for (const entry of await fs.readdir(path.join(folder, relative), { withFileTypes: true })) {
      const name = `${relative}/${entry.name}`
      // Python's bytecode cache is made by running a program here, not part of it.
      if (entry.isDirectory()) { if (entry.name !== '__pycache__') await walk(name) }
      else if (entry.isFile()) files.push({ name, data: await fs.readFile(path.join(folder, name)) })
    }
  }
  if (JSON.parse(description).contractVersion >= 7) await walk('server')
  else files.push({ name: 'server/index.mjs', data: await fs.readFile(path.join(folder, 'server', 'index.mjs')) })
  await walk('ui')
  for (const needed of ['server/index.mjs', 'ui/index.html']) {
    if (!files.some((file) => file.name === needed)) throw new Error(`${folder}: ${needed} is missing`)
  }
  return files
}
