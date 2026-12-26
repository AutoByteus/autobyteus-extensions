// What an extension brings to agents from contract version 8 (AutoByteus's extensions.md, part 1): the form of its
// tools, and its skill folders. Checked as AutoByteus reads them, so that a package it would refuse, or whose skill it
// would leave out, is not packed or listed.
import fs from 'node:fs/promises'
import path from 'node:path'

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/
/** The keywords of each type. A new type or keyword is a new contract version. */
const KEYWORDS = {
  object: ['type', 'description', 'properties', 'required'],
  array: ['type', 'description', 'items'],
  string: ['type', 'description', 'enum', 'pattern'],
  integer: ['type', 'description', 'minimum', 'maximum'],
  number: ['type', 'description', 'minimum', 'maximum'],
  boolean: ['type', 'description'],
}

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const isText = (value) => typeof value === 'string' && value.trim() !== ''

function must(condition, where, problem) {
  if (!condition) throw new Error(`${where} ${problem}`)
}

function checkKeys(value, allowed, where) {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key))
  must(unknown === undefined, where, `may not hold ${unknown}`)
}

/** The `properties` and `required` of an object. */
function checkMembers({ properties = {}, required = [] }, where) {
  must(isRecord(properties), where, 'has properties that are no object')
  for (const [name, schema] of Object.entries(properties)) {
    must(name !== '', where, 'has a property without a name')
    checkSchema(schema, `${where}.${name}`)
  }
  must(Array.isArray(required) && new Set(required).size === required.length
    && required.every((name) => isText(name) && Object.hasOwn(properties, name)), where, 'has a required list that does not name its properties')
}

function checkSchema(schema, where) {
  must(isRecord(schema) && Object.hasOwn(KEYWORDS, schema.type), where, 'has no type of the list')
  checkKeys(schema, KEYWORDS[schema.type], where)
  const { type, description, items, pattern, minimum, maximum } = schema
  must(description === undefined || isText(description), where, 'has an empty description')
  if (type === 'object') checkMembers(schema, where)
  if (type === 'array') checkSchema(items, `${where}.items`)
  if (schema.enum !== undefined) {
    must(pattern === undefined, where, 'has both enum and pattern')
    must(Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.every((value) => typeof value === 'string')
      && new Set(schema.enum).size === schema.enum.length, where, 'has an enum that is no list of different strings')
  }
  if (pattern !== undefined) must(typeof pattern === 'string' && RegExp(pattern), where, 'has a pattern that is no string')
  must([minimum, maximum].every((value) => value === undefined || Number.isFinite(value))
    && !(minimum > maximum), where, 'has limits that are no numbers in order')
}

/** Checks an `agentTools` list; throws with the first problem. */
export function checkAgentTools(agentTools) {
  must(Array.isArray(agentTools), 'agentTools', 'is not a list')
  const names = new Set()
  agentTools.forEach((tool, index) => {
    const where = `agentTools[${index}]`
    must(isRecord(tool) && typeof tool.name === 'string' && TOOL_NAME.test(tool.name), where, 'has no usable name')
    must(!names.has(tool.name), where, `repeats the name ${tool.name}`)
    names.add(tool.name)
    must(isText(tool.description), where, 'has no description')
    const schema = tool.inputSchema
    must(isRecord(schema) && schema.type === 'object', where, 'has an inputSchema that is no object')
    checkKeys(schema, ['type', 'properties', 'required'], `${where}.inputSchema`) // no description on the outermost one
    checkMembers(schema, `${where}.inputSchema`)
  })
}

/** Checks `skills/<name>/`: one skill in each folder, which its SKILL.md names. Returns whether there is any. */
export async function checkSkills(folder) {
  let entries
  try {
    entries = await fs.readdir(path.join(folder, 'skills'), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  for (const entry of entries) {
    const where = path.join(folder, 'skills', entry.name)
    must(entry.isDirectory(), where, "is not a skill's folder")
    const text = await fs.readFile(path.join(where, 'SKILL.md'), 'utf8').catch(() => '')
    const lines = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1].split(/\r?\n/) ?? []
    const at = (field) => lines.findIndex((line) => line.startsWith(`${field}:`))
    const [name, description] = [at('name'), at('description')]
    must(name >= 0 && lines[name].slice('name:'.length).trim() === entry.name, where, `needs a SKILL.md that names the skill ${entry.name}`)
    must(description > name && lines.slice(description).join('\n').slice('description:'.length).trim() !== '',
      where, 'needs a description in its SKILL.md, after the name')
  }
  return entries.length > 0
}
