/**
 * One message of the chat. The user's own text without the editor context
 * that was sent along, the assistant's text, reasoning and tool calls.
 */
import { memo, type ReactNode } from 'react'
import type { UIMessage } from 'ai'
import MaterialIcon from '@/shared/components/material-icon'
import { TOOLS, type Respond } from '../agent/tools'
import Markdown from './markdown'
import Thinking from './thinking'
import ToolCard from './tool-card'
import { boxed, plain, ruleAbove, surface } from './themed'
import ImagePreview from './image-preview'

export const CONTEXT_OPEN = '<editor-context>'

const toolNameOf = (part: any): string | undefined =>
  part.type === 'dynamic-tool'
    ? part.toolName
    : part.type.startsWith('tool-')
      ? part.type.slice(5)
      : undefined

// A tool the browser does not know, such as one of an MCP server the server connects to: its title and its first text argument
function otherToolLabel(part: any, name: string) {
  const title = part.title || name
  const first = Object.values(part.input ?? {}).find(value => typeof value === 'string')
  if (typeof first !== 'string' || !first.trim()) return title
  // A whole file as argument is cut short
  const text = first.replace(/\s+/g, ' ').trim()
  return `${title}: “${text.length > 100 ? `${text.slice(0, 100)}…` : text}”`
}

function resultText(output: unknown) {
  if (output === undefined || output === null) return undefined
  return typeof output === 'string' ? output : JSON.stringify(output, null, 2)
}

function UserMessage({ message }: { message: UIMessage }) {
  return (
    <div className="align-self-end rounded-3 px-3 py-2" style={{ ...surface, ...plain, maxWidth: '85%' }}>
      {message.parts.map((part, index) => {
        if (part.type === 'text') {
          return <Markdown text={part.text.split(CONTEXT_OPEN)[0].trimEnd()} key={index} />
        }
        if (part.type === 'file' && part.mediaType === 'application/pdf') {
          return (
            <span className="badge d-inline-flex align-items-center gap-1 me-1" style={{ ...boxed, ...plain }} key={index}>
              <MaterialIcon type="picture_as_pdf" /> {part.filename ?? 'Attached PDF'}
            </span>
          )
        }
        if (part.type === 'file') {
          const name = part.filename ?? 'Attached image'
          return (
            <ImagePreview src={part.url} name={name} key={index}>
              <img className="rounded me-1" style={{ ...boxed, height: 48 }} src={part.url} alt={name} tabIndex={0} />
            </ImagePreview>
          )
        }
        return null
      })}
    </div>
  )
}

function AssistantMessage({
  message,
  streaming,
  respond,
}: {
  message: UIMessage
  streaming: boolean
  respond: Respond
}) {
  // Reasoning and tool calls in a row share one box, a line between each;
  // the reply's text in between starts a new box
  const blocks: ReactNode[] = []
  let steps: ReactNode[] = []
  const endSteps = () => {
    if (steps.length) {
      blocks.push(
        <div className="rounded overflow-hidden" style={boxed} key={`steps-${blocks.length}`}>
          {steps}
        </div>
      )
      steps = []
    }
  }
  const addStep = (step: ReactNode, key: string | number) => {
    steps.push(
      <div className="px-2 py-1" style={steps.length ? ruleAbove : undefined} key={key}>
        {step}
      </div>
    )
  }
  message.parts.forEach((part: any, index) => {
    if (part.type === 'text') {
      endSteps()
      blocks.push(<Markdown text={part.text} key={index} />)
      return
    }
    if (part.type === 'reasoning') {
      const active = streaming && index === message.parts.length - 1
      addStep(<Thinking text={part.text} active={active} />, index)
      return
    }
    const name = toolNameOf(part)
    if (!name) return
    const tool = TOOLS[name]
    // The card shows up as soon as the model starts the call; its input is incomplete until then, so neither the label nor the tool's own content can use it
    if (part.state === 'input-streaming') {
      const preparing = `Preparing ${tool ? tool.title : part.title || name}`
      addStep(
        streaming ? (
          <ToolCard name={name} state={part.state} label={`${preparing}…`} />
        ) : (
          // The reply was stopped or failed before the call was complete
          <ToolCard name={name} state="output-error" label={preparing} errorText="The reply ended before the call was complete." />
        ),
        part.toolCallId
      )
      return
    }
    addStep(
      <ToolCard
        name={name}
        state={part.state}
        label={tool ? (part.input ? tool.label(part.input) : name) : otherToolLabel(part, name)}
        errorText={part.errorText}
        links={tool?.links?.(part)}
        result={!tool && part.state === 'output-available' ? resultText(part.output) : undefined}
      >
        {tool?.body?.(part, respond)}
      </ToolCard>,
      part.toolCallId
    )
  })
  endSteps()
  return <div className="d-flex flex-column gap-2">{blocks}</div>
}

export default memo(function MessageView({
  message,
  streaming,
  respond,
}: {
  message: UIMessage
  streaming: boolean
  respond: Respond
}) {
  return message.role === 'user' ? (
    <UserMessage message={message} />
  ) : (
    <AssistantMessage message={message} streaming={streaming} respond={respond} />
  )
})
