// Desktop Control's tools as an agent's call reaches the part, for its tests: which tool does an action, and what the
// agent is answered in short.

const TOOL_OF = {
  click: 'click_on_desktop', drag: 'drag_on_desktop', scroll: 'scroll_on_desktop', type: 'type_on_desktop', keys: 'press_keys_on_desktop',
}

/** `{ outcome: 'done', picture? }`, or `{ outcome: 'refused', reason, message }`. */
const told = ({ isError, content, structuredContent }) => (isError
  ? { outcome: 'refused', reason: structuredContent.reason, message: content[0].text }
  : { outcome: 'done', ...(structuredContent.path && { picture: structuredContent }) })

export const lookAs = async (part, ctx, run) => told(await part.agentTools.view_desktop(ctx, { run, arguments: {} }))

export const actAs = async (part, ctx, run, { type, ...input }) =>
  told(await part.agentTools[TOOL_OF[type]](ctx, { run, arguments: input }))
